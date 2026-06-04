import { PDFDocument, PDFPage, PDFFont, StandardFonts, rgb, PDFName, PDFArray, PDFDict, PDFHexString, PDFNumber, PDFRef, PDFStream, PDFRawStream, asPDFName, PDFString } from 'pdf-lib'
import forge from 'node-forge'
import SignPdf from 'node-signpdf'
import { plainAddPlaceholder, findByteRange } from 'node-signpdf/dist/helpers'
import fs from 'fs'
import path from 'path'
import crypto from 'crypto'

const PDFS_DIR          = process.env.PDFS_DIR          || path.join(process.cwd(), 'pdfs')
const CERTS_DIR         = process.env.CERTS_DIR         || path.join(process.cwd(), 'certs')
const UPLOAD_SERVER_URL = process.env.UPLOAD_SERVER_URL || 'http://localhost:9004'
const UPLOAD_MODULE     = process.env.UPLOAD_MODULE || 'pdfviewer'
const UPLOAD_FILEDB     = process.env.UPLOAD_FILEDB || 'filedb'

async function fetchOriginalPdf(docId: string, module_?: string | null, fileds_?: string | null): Promise<Buffer> {
  const mod = module_ || UPLOAD_MODULE
  const fld = fileds_ || UPLOAD_FILEDB
  const url = `${UPLOAD_SERVER_URL}/file/${mod}/${fld}/${docId}`
  const res = await fetch(url, {
    headers: { 'x-access-key': process.env.UPLOAD_SERVER_ACCESS_KEY || '' },
  })
  if (!res.ok) throw new Error(`Upload server returned ${res.status} for docId: ${docId} (url: ${url})`)
  return Buffer.from(await res.arrayBuffer())
}

export interface SignatureSlot {
  slotIndex: number
  label: string
  x: number
  y: number
  width: number
  height: number
}

export const SIGNATURE_SLOTS: SignatureSlot[] = [
  { slotIndex: 0, label: 'Approved by:', x: 347, y: 55, width: 200, height: 100 },
]

export const TOTAL_SLOTS = SIGNATURE_SLOTS.length
export const DEFAULT_PAGE_WIDTH  = 595
export const DEFAULT_PAGE_HEIGHT = 842

export async function getDocumentHash(docId: string, module_?: string | null, fileds_?: string | null): Promise<string> {
  const pdfBytes = await fetchOriginalPdf(docId, module_, fileds_)
  return crypto.createHash('sha256').update(pdfBytes).digest('hex')
}

interface SlotSigData {
  slotIndex: number
  signature: string
  certificate: string
  timestamp: string
  docId: string
  docHash: string
  fullName: string
  position: string
  signatureImage: string | null
  signedAttrsDer?: string
}

// ---------------------------------------------------------------------------
// Adobe-style PDF signature appearance stream
//
// Produces the classic two-column layout:
//   LEFT  column: pen/quill icon (or embedded signature image)
//   RIGHT column: "Digitally signed by <CN>"
//                 "DN: cn=<CN>, o=<O>, c=<C>"
//                 "Date: YYYY.MM.DD HH:MM:SS +TZ"
//                 "Reason: ..."
//                 "Location: ..."
//
// The resulting XObject is registered on the signature widget annotation so
// any PDF reader (Adobe Acrobat, Foxit, Evince, Chrome, etc.) renders it,
// and clicking the widget opens the certificate details panel — exactly the
// same behaviour as a natively-signed Adobe document.
// ---------------------------------------------------------------------------

/**
 * Format a Date the way Adobe does: "2025.06.03 10:22:14 +08'00'"
 */
function formatAdobeDate(d: Date): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0')
  const yyyy = d.getUTCFullYear()
  const MM   = pad(d.getUTCMonth() + 1)
  const dd   = pad(d.getUTCDate())
  const hh   = pad(d.getUTCHours())
  const mm   = pad(d.getUTCMinutes())
  const ss   = pad(d.getUTCSeconds())
  // PNPKI certs are PH time (UTC+8); adjust if your env uses different TZ
  return `${yyyy}.${MM}.${dd} ${hh}:${mm}:${ss} +08'00'`
}

/**
 * Build a PDF content-stream that draws the Adobe-style signature appearance.
 *
 * The stream uses only the standard 14 fonts (Helvetica / Helvetica-Bold)
 * so no font embedding is required for the XObject itself.
 *
 * Coordinate origin is the bottom-left of the signature rectangle.
 */
function buildAdobeAppearanceStream(params: {
  signerCN: string
  signerDN: string          // full distinguished name string
  dateStr: string           // pre-formatted date
  reason: string
  location: string
  rectWidth: number
  rectHeight: number
  hasImage: boolean
}): string {
  const { signerCN, signerDN, dateStr, reason, location, rectWidth, rectHeight, hasImage } = params

  // Layout constants (in PDF user-space units = points)
  const MARGIN       = 4
  const ICON_COL_W   = hasImage ? rectWidth * 0.38 : 28   // left column width
  const TEXT_COL_X   = ICON_COL_W + MARGIN * 2
  const TEXT_COL_W   = rectWidth - TEXT_COL_X - MARGIN
  const LINE_H       = 9.5
  const BOLD_SIZE    = 8.5
  const NORMAL_SIZE  = 7.5
  const LABEL_SIZE   = 6.5
  const TICK_COLOR   = '0.08 0.35 0.7'   // blue tick/icon color (RGB)
  const TEXT_COLOR   = '0.05 0.05 0.05'  // near-black
  const LABEL_COLOR  = '0.35 0.35 0.45'  // grey for labels

  // Text lines for the right column (bottom-up because PDF y=0 is bottom)
  // We'll stack: Location, Reason, Date, DN, "Digitally signed by CN"
  const lines: Array<{ text: string; size: number; bold: boolean; color: string }> = [
    { text: `Digitally signed by ${signerCN}`, size: BOLD_SIZE,   bold: true,  color: TEXT_COLOR  },
    { text: signerDN,                           size: LABEL_SIZE,  bold: false, color: LABEL_COLOR },
    { text: `Date: ${dateStr}`,                 size: NORMAL_SIZE, bold: false, color: TEXT_COLOR  },
    { text: `Reason: ${reason}`,                size: NORMAL_SIZE, bold: false, color: TEXT_COLOR  },
    { text: `Location: ${location}`,            size: NORMAL_SIZE, bold: false, color: TEXT_COLOR  },
  ]

  const totalTextH = lines.length * LINE_H
  let   textStartY = MARGIN + totalTextH  // we'll draw top-down

  // ------------------------------------------------------------------
  // Build the PDF content stream as a string
  // ------------------------------------------------------------------
  const ops: string[] = []

  // Save graphics state
  ops.push('q')

  // ---- Background: very light blue-grey, exactly like Acrobat's default ----
  ops.push(`${0.95} ${0.97} ${1.0} rg`)  // fill color
  ops.push(`0 0 ${rectWidth} ${rectHeight} re f`)

  // ---- Left column: pen icon (vector, no font needed) ----
  // A simple shield/pen glyph approximating Acrobat's signature icon
  const iconX = MARGIN + 2
  const iconCY = rectHeight / 2
  const iconR  = Math.min(ICON_COL_W / 2 - MARGIN, rectHeight / 2 - MARGIN, 12)

  // Outer circle (blue)
  ops.push(`${TICK_COLOR} RG`)
  ops.push(`${TICK_COLOR} rg`)
  ops.push(`1.2 w`)
  // Draw simplified pen nib shape using bezier curves
  const px = iconX + iconR
  const py = iconCY
  // Circle
  const k  = 0.5523  // bezier approximation constant for circle
  ops.push([
    `${px + iconR} ${py} m`,
    `${px + iconR} ${py + iconR * k} ${px + iconR * k} ${py + iconR} ${px} ${py + iconR} c`,
    `${px - iconR * k} ${py + iconR} ${px - iconR} ${py + iconR * k} ${px - iconR} ${py} c`,
    `${px - iconR} ${py - iconR * k} ${px - iconR * k} ${py - iconR} ${px} ${py - iconR} c`,
    `${px + iconR * k} ${py - iconR} ${px + iconR} ${py - iconR * k} ${px + iconR} ${py} c`,
    'B',
  ].join('\n'))

  // Pen nib / checkmark inside circle (white)
  ops.push(`1 1 1 rg 1 1 1 RG 1.5 w`)
  const cX = px, cY = py
  ops.push([
    `${cX - iconR * 0.45} ${cY - 0.05} m`,
    `${cX - iconR * 0.1} ${cY - iconR * 0.45} l`,
    `${cX + iconR * 0.45} ${cY + iconR * 0.35} l`,
    'S',
  ].join('\n'))

  // Divider line between left and right columns
  ops.push(`${LABEL_COLOR} RG 0.4 w`)
  const divX = ICON_COL_W + MARGIN
  ops.push(`${divX} ${MARGIN} m ${divX} ${rectHeight - MARGIN} l S`)

  // ---- Right column: text ----
  ops.push('BT')  // Begin text

  textStartY = rectHeight - MARGIN - LINE_H * 0.4

  for (const line of lines) {
    const fontName = line.bold ? '/HeBo' : '/He'
    ops.push(`${fontName} ${line.size} Tf`)

    // Set color
    const [r, g, b] = line.color.split(' ').map(Number)
    ops.push(`${r} ${g} ${b} rg`)

    // Clip text to text column width — we just place it; overflow is cropped by clip
    ops.push(`${TEXT_COL_X} ${textStartY} Td`)
    // Escape special PDF string characters
    const escaped = line.text
      .replace(/\\/g, '\\\\')
      .replace(/\(/g, '\\(')
      .replace(/\)/g, '\\)')
    ops.push(`(${escaped}) Tj`)

    // Reset to absolute position for next line (use Tm)
    textStartY -= LINE_H
    ops.push(`${TEXT_COL_X} ${textStartY} Td`)
    // undo the implicit cursor movement by resetting Td
  }

  ops.push('ET')  // End text

  // Restore graphics state
  ops.push('Q')

  return ops.join('\n')
}

/**
 * Register the two standard fonts as resources in an XObject resource dict.
 * pdf-lib doesn't expose direct XObject building, so we patch the raw dict.
 */
function makeFontResourceDict(pdfDoc: PDFDocument): PDFDict {
  const context = pdfDoc.context
  // /He  → Helvetica
  // /HeBo → Helvetica-Bold
  const dict = context.obj({
    Type:    PDFName.of('Font'),
  }) as PDFDict
  // We return a Resources dict that includes both fonts as standard (not embedded)
  return context.obj({
    Font: context.obj({
      He:   context.obj({ Type: PDFName.of('Font'), Subtype: PDFName.of('Type1'), BaseFont: PDFName.of('Helvetica') }),
      HeBo: context.obj({ Type: PDFName.of('Font'), Subtype: PDFName.of('Type1'), BaseFont: PDFName.of('Helvetica-Bold') }),
    }),
  }) as PDFDict
}

/**
 * Add an interactive AcroForm signature field (widget annotation) to the page.
 *
 * This is the key function that makes the signature CLICKABLE in any reader:
 *   - A /Sig field is created in the AcroForm
 *   - A widget annotation referencing it is added to the page's /Annots array
 *   - An appearance stream (XObject) is attached so the reader renders our custom look
 *
 * node-signpdf's `plainAddPlaceholder` later fills in the /ByteRange and /Contents
 * placeholders in this same field, completing the cryptographic signature.
 */
async function addClickableSignatureField(
  pdfDoc: PDFDocument,
  pageIndex: number,
  slot: SignatureSlot,
  sigData: SlotSigData,
  fieldName: string,
): Promise<void> {
  const context = pdfDoc.context
  const pages   = pdfDoc.getPages()
  const page    = pages[pageIndex]
  const { width: pageW, height: pageH } = page.getSize()

  // PDF rect: [llx, lly, urx, ury] — pdf-lib y=0 is bottom of page
  const llx = slot.x
  const lly = slot.y
  const urx = slot.x + slot.width
  const ury = slot.y + slot.height

  // ---- Extract display data from cert ----
  let signerCN   = sigData.fullName
  let signerOrg  = ''
  let signerC    = ''
  let signerDN   = ''
  try {
    const cert  = forge.pki.certificateFromPem(sigData.certificate)
    signerCN    = cert.subject.getField('CN')?.value ?? sigData.fullName
    signerOrg   = cert.subject.getField('O')?.value  ?? ''
    signerC     = cert.subject.getField('C')?.value  ?? ''
    const parts: string[] = []
    if (signerCN)  parts.push(`cn=${signerCN}`)
    if (signerOrg) parts.push(`o=${signerOrg}`)
    if (signerC)   parts.push(`c=${signerC}`)
    signerDN = parts.join(', ')
  } catch { /* fall back to fullName */ }

  const dateStr = formatAdobeDate(new Date(sigData.timestamp))
  const reason   = sigData.position || 'Approved'
  const location = 'Philippines'

  // ---- Build appearance XObject stream ----
  const appearanceContent = buildAdobeAppearanceStream({
    signerCN,
    signerDN,
    dateStr,
    reason,
    location,
    rectWidth:  slot.width,
    rectHeight: slot.height,
    hasImage:   false,
  })

  const resourceDict = makeFontResourceDict(pdfDoc)
  const xObjectStream = context.stream(appearanceContent, {
    Type:      PDFName.of('XObject'),
    Subtype:   PDFName.of('Form'),
    FormType:  PDFNumber.of(1),
    BBox:      context.obj([0, 0, slot.width, slot.height]),
    Resources: resourceDict,
  })
  const xObjectRef = context.register(xObjectStream)

  const apDict = context.obj({
    N: xObjectRef,
  })

  // ---- Build the widget annotation ----
  // /Sig field + widget in one dict (merged, as node-signpdf expects)
  const sigFieldDict = context.obj({
    Type:    PDFName.of('Annot'),
    Subtype: PDFName.of('Widget'),
    FT:      PDFName.of('Sig'),
    Rect:    context.obj([llx, lly, urx, ury]),
    T:       PDFString.of(fieldName),
    F:       PDFNumber.of(4),          // Print flag
    P:       page.ref,
    AP:      apDict,
    // DA is required for Sig fields; empty string is conventional
    DA:      PDFString.of(''),
    // V will be filled in by node-signpdf (the /Sig value dict with ByteRange+Contents)
  }) as PDFDict

  const sigFieldRef = context.register(sigFieldDict)

  // ---- Add to page /Annots ----
  const pageDict = page.node
  const existingAnnots = pageDict.lookup(PDFName.of('Annots'))
  if (existingAnnots instanceof PDFArray) {
    existingAnnots.push(sigFieldRef)
  } else {
    pageDict.set(PDFName.of('Annots'), context.obj([sigFieldRef]))
  }

  // ---- Ensure AcroForm exists and register field ----
  const catalog = pdfDoc.catalog
  let acroForm = catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)
  if (!acroForm) {
    const acroFormDict = context.obj({
      Fields: context.obj([]),
      SigFlags: PDFNumber.of(3),  // SignaturesExist | AppendOnly
    }) as PDFDict
    const acroFormRef = context.register(acroFormDict)
    catalog.set(PDFName.of('AcroForm'), acroFormRef)
    acroForm = acroFormDict
  } else {
    // Ensure SigFlags = 3
    acroForm.set(PDFName.of('SigFlags'), PDFNumber.of(3))
  }

  const fieldsArray = acroForm.lookup(PDFName.of('Fields'))
  if (fieldsArray instanceof PDFArray) {
    fieldsArray.push(sigFieldRef)
  } else {
    acroForm.set(PDFName.of('Fields'), context.obj([sigFieldRef]))
  }
}

// ---------------------------------------------------------------------------
// Placeholder block for unsigned slots (visual only, no annotation)
// ---------------------------------------------------------------------------
async function drawPlaceholderBlock(
  lastPage: PDFPage,
  slot: SignatureSlot,
  fonts: { helvetica: PDFFont; helveticaBold: PDFFont },
): Promise<void> {
  const { helvetica, helveticaBold } = fonts
  const { x, y, width, height } = slot
  const cx = x + width / 2
  const cy = y + height / 2

  lastPage.drawRectangle({
    x, y, width, height,
    color: rgb(0.95, 0.97, 1),
    borderColor: rgb(0.13, 0.38, 0.73),
    borderWidth: 1, opacity: 1, borderOpacity: 0.45,
  })

  const label  = 'DIGITAL SIGNATURE'
  const labelW = helveticaBold.widthOfTextAtSize(label, 8)
  lastPage.drawText(label, {
    x: cx - labelW / 2, y: cy - 2,
    size: 8, font: helveticaBold,
    color: rgb(0.13, 0.38, 0.73), opacity: 0.75,
  })

  const sub  = 'Awaiting signature'
  const subW = helvetica.widthOfTextAtSize(sub, 7)
  lastPage.drawText(sub, {
    x: cx - subW / 2, y: cy - 14,
    size: 7, font: helvetica,
    color: rgb(0.4, 0.4, 0.5), opacity: 0.7,
  })
}

// ---------------------------------------------------------------------------
// Footer: "Digitally signed by … | <date>" across bottom of every page
// ---------------------------------------------------------------------------
function drawSignedFooter(
  page: PDFPage,
  signers: SlotSigData[],
  fonts: { helvetica: PDFFont },
): void {
  const { width } = page.getSize()
  const lineHeight = 10
  const baseY      = 8
  const totalH     = signers.length * lineHeight + 6

  page.drawLine({
    start: { x: 30, y: baseY + totalH }, end: { x: width - 30, y: baseY + totalH },
    thickness: 0.3, color: rgb(0.4, 0.4, 0.5), opacity: 0.4,
  })

  signers.forEach((s, i) => {
    const readableDate = s.timestamp.replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC')
    const text  = `Digitally signed by ${s.fullName}  |  ${readableDate}`
    const textW = fonts.helvetica.widthOfTextAtSize(text, 6.5)
    page.drawText(text, {
      x: (width - textW) / 2,
      y: baseY + (signers.length - 1 - i) * lineHeight,
      size: 6.5, font: fonts.helvetica,
      color: rgb(0.2, 0.2, 0.35), opacity: 0.6,
    })
  })
}

// ---------------------------------------------------------------------------
// Public: overlay unsigned placeholders (no change in behaviour)
// ---------------------------------------------------------------------------
export async function overlaySignaturePlaceholders(pdfBuffer: Buffer): Promise<Buffer> {
  const pdfDoc   = await PDFDocument.load(pdfBuffer)
  const pages    = pdfDoc.getPages()
  const helvetica     = await pdfDoc.embedFont(StandardFonts.Helvetica)
  const helveticaBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold)

  for (const page of pages) {
    for (const slot of SIGNATURE_SLOTS) {
      await drawPlaceholderBlock(page, slot, { helvetica, helveticaBold })
    }
  }

  return Buffer.from(await pdfDoc.save())
}

// ---------------------------------------------------------------------------
// Public: server-side sign (uses server P12 directly)
// ---------------------------------------------------------------------------
export async function embedSignature(
  docId: string,
  slotIndex: number,
  signatureB64: string,
  certPem: string,
  fullName?: string | null,
  position?: string | null,
  signatureImageBase64?: string | null,
): Promise<string> {
  const outputPath   = path.join(PDFS_DIR, 'signed', `${docId}.pdf`)
  const sigDataPath  = path.join(PDFS_DIR, 'signed', `${docId}.sig.json`)

  const slot = SIGNATURE_SLOTS[slotIndex]
  if (!slot) throw new Error(`Invalid slot index: ${slotIndex}`)

  const mobileCert  = forge.pki.certificateFromPem(certPem)
  const signerName  = mobileCert.subject.getField('CN')?.value ?? 'Unknown'
  const signerOrg   = mobileCert.subject.getField('O')?.value  ?? ''
  const timestamp   = new Date().toISOString()
  const docHash     = await getDocumentHash(docId)
  const displayName = fullName?.trim() || signerName

  let allSlotData: SlotSigData[] = []
  if (fs.existsSync(sigDataPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(sigDataPath, 'utf8'))
      if (Array.isArray(existing)) allSlotData = existing
    } catch { /* start fresh */ }
  }

  allSlotData = allSlotData.filter(s => s.slotIndex !== slotIndex)
  allSlotData.push({
    slotIndex, signature: signatureB64, certificate: certPem,
    timestamp, docId, docHash, fullName: displayName,
    position: position?.trim() ?? '', signatureImage: signatureImageBase64 ?? null,
  })

  const pdfBytes = await fetchOriginalPdf(docId)
  const pdfDoc   = await PDFDocument.load(pdfBytes)
  pdfDoc.setSubject('Digitally Signed Document')
  pdfDoc.setProducer('PDF Signing App')
  pdfDoc.setModificationDate(new Date())

  const pages    = pdfDoc.getPages()
  const helveticaBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold)
  const helvetica     = await pdfDoc.embedFont(StandardFonts.Helvetica)
  const fonts = { helvetica, helveticaBold }

  const sorted = [...allSlotData].sort((a, b) => a.slotIndex - b.slotIndex)

  // Add clickable AcroForm signature field on the LAST page only
  // (common convention: signature block on the last page)
  const lastPageIndex = pages.length - 1
  for (const slotData of sorted) {
    const slotDef = SIGNATURE_SLOTS[slotData.slotIndex]
    if (slotDef) {
      await addClickableSignatureField(pdfDoc, lastPageIndex, slotDef, slotData, `Sig_${slotData.slotIndex}`)
    }
  }

  // Footer on every page
  for (const page of pages) {
    drawSignedFooter(page, sorted, fonts)
  }

  const annotatedBytes = await pdfDoc.save({ useObjectStreams: false })

  const pdfWithPlaceholder = plainAddPlaceholder({
    pdfBuffer: Buffer.from(annotatedBytes),
    reason: `Signed by ${signerName}${signerOrg ? ` (${signerOrg})` : ''}`,
    name: signerName,
    signatureLength: 8192,
  })

  const p12Buffer  = fs.readFileSync(path.join(CERTS_DIR, 'signer.p12'))
  const passphrase = process.env.P12_PASSWORD
  if (!passphrase) throw new Error('P12_PASSWORD environment variable is not set')
  const signedPdfBuffer = SignPdf.sign(pdfWithPlaceholder, p12Buffer, { passphrase })

  fs.writeFileSync(outputPath, signedPdfBuffer)
  fs.writeFileSync(sigDataPath, JSON.stringify(allSlotData, null, 2))

  return outputPath
}

// ---------------------------------------------------------------------------
// Public: prepare PDF for CLIENT-side signing (two-phase: prepare → embed)
// ---------------------------------------------------------------------------
export interface PrepareForClientResult {
  signedAttrsDer: Buffer
  cmsDer: Buffer
  prePreparedPdf: Buffer
  byteRange: number[]
  signingTimestamp: string
  pendingSlotDataJson: string
}

export async function preparePdfForClientSigning(
  docId: string,
  slotIndex: number,
  certPem: string,
  fullName?: string | null,
  position?: string | null,
  signatureImageBase64?: string | null,
  chainPems?: string[],
  module_?: string | null,
  fileds_?: string | null,
): Promise<PrepareForClientResult> {
  const sigDataPath = path.join(PDFS_DIR, 'signed', `${docId}.sig.json`)
  const slot = SIGNATURE_SLOTS[slotIndex]
  if (!slot) throw new Error(`Invalid slot index: ${slotIndex}`)

  const mobileCert  = forge.pki.certificateFromPem(certPem)
  const signerName  = mobileCert.subject.getField('CN')?.value ?? 'Unknown'
  const signerOrg   = mobileCert.subject.getField('O')?.value  ?? ''
  const timestamp   = new Date().toISOString()
  const signingDate = new Date(timestamp)
  const docHash     = await getDocumentHash(docId, module_, fileds_)
  const displayName = fullName?.trim() || signerName

  let allSlotData: SlotSigData[] = []
  if (fs.existsSync(sigDataPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(sigDataPath, 'utf8'))
      if (Array.isArray(existing)) allSlotData = existing
    } catch { /* start fresh */ }
  }

  allSlotData = allSlotData.filter(s => s.slotIndex !== slotIndex)
  allSlotData.push({
    slotIndex, signature: '', certificate: certPem,
    timestamp, docId, docHash, fullName: displayName,
    position: position?.trim() ?? '', signatureImage: signatureImageBase64 ?? null,
  })

  const pdfBytes = await fetchOriginalPdf(docId, module_, fileds_)
  const pdfDoc   = await PDFDocument.load(pdfBytes)
  pdfDoc.setSubject('Digitally Signed Document')
  pdfDoc.setProducer('PDF Signing App')
  pdfDoc.setModificationDate(signingDate)

  const pages    = pdfDoc.getPages()
  const helveticaBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold)
  const helvetica     = await pdfDoc.embedFont(StandardFonts.Helvetica)
  const fonts = { helvetica, helveticaBold }

  const sorted = [...allSlotData].sort((a, b) => a.slotIndex - b.slotIndex)

  // Add clickable AcroForm fields on last page
  const lastPageIndex = pages.length - 1
  for (const sd of sorted) {
    const slotDef = SIGNATURE_SLOTS[sd.slotIndex]
    if (slotDef) {
      await addClickableSignatureField(pdfDoc, lastPageIndex, slotDef, sd, `Sig_${sd.slotIndex}`)
    }
  }

  // Footer on every page
  for (const page of pages) {
    drawSignedFooter(page, sorted, fonts)
  }

  const annotatedBytes     = await pdfDoc.save({ useObjectStreams: false })
  const pdfWithPlaceholder = plainAddPlaceholder({
    pdfBuffer: Buffer.from(annotatedBytes),
    reason: `Signed by ${signerName}${signerOrg ? ` (${signerOrg})` : ''}`,
    name: signerName,
    signatureLength: 8192,
  })

  // ---- Compute byte ranges manually (same logic as before) ----
  const { byteRangePlaceholder } = findByteRange(pdfWithPlaceholder)
  const byteRangePos   = pdfWithPlaceholder.indexOf(byteRangePlaceholder!)
  const byteRangeEnd   = byteRangePos + byteRangePlaceholder!.length
  const contentsTagPos = pdfWithPlaceholder.indexOf('/Contents ', byteRangeEnd)
  const placeholderPos = pdfWithPlaceholder.indexOf('<', contentsTagPos)
  const placeholderEnd = pdfWithPlaceholder.indexOf('>', placeholderPos)
  const placeholderLenWithBrackets = placeholderEnd + 1 - placeholderPos

  const byteRange = [0, 0, 0, 0]
  byteRange[1] = placeholderPos
  byteRange[2] = byteRange[1] + placeholderLenWithBrackets
  byteRange[3] = pdfWithPlaceholder.length - byteRange[2]

  let actualByteRange = `/ByteRange [${byteRange.join(' ')}]`
  actualByteRange += ' '.repeat(byteRangePlaceholder!.length - actualByteRange.length)

  const prePreparedPdf = Buffer.concat([
    pdfWithPlaceholder.slice(0, byteRangePos),
    Buffer.from(actualByteRange),
    pdfWithPlaceholder.slice(byteRangeEnd),
  ])

  const signedContent = Buffer.concat([
    prePreparedPdf.slice(byteRange[0], byteRange[0] + byteRange[1]),
    prePreparedPdf.slice(byteRange[2], byteRange[2] + byteRange[3]),
  ])

  // ---- Build detached CMS using the server key + client certificate ----
  const p12Path    = path.join(CERTS_DIR, 'signer.p12')
  const p12Buffer  = fs.readFileSync(p12Path)
  const passphrase = process.env.P12_PASSWORD
  if (!passphrase) throw new Error('P12_PASSWORD environment variable is not set')
  const forgeBuf  = forge.util.createBuffer(p12Buffer.toString('binary'))
  const p12Asn1   = forge.asn1.fromDer(forgeBuf)
  const p12       = forge.pkcs12.pkcs12FromAsn1(p12Asn1, passphrase)
  const keyBags   = p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })
  const serverKey = keyBags[forge.pki.oids.pkcs8ShroudedKeyBag]![0].key as forge.pki.rsa.PrivateKey

  const p7 = forge.pkcs7.createSignedData()
  p7.content = forge.util.createBuffer(signedContent.toString('binary'))
  p7.addCertificate(mobileCert)
  if (chainPems?.length) {
    for (const pem of chainPems) {
      try { p7.addCertificate(forge.pki.certificateFromPem(pem)) } catch { /* skip malformed */ }
    }
  }
  p7.addSigner({
    key: serverKey,
    certificate: mobileCert,
    digestAlgorithm: forge.pki.oids.sha256,
    authenticatedAttributes: [
      { type: forge.pki.oids.contentType, value: forge.pki.oids.data },
      { type: forge.pki.oids.signingTime, value: signingDate as unknown as string },
      { type: forge.pki.oids.messageDigest },
    ],
  })
  p7.sign({ detached: true })

  const signedAttrsAsn1     = ((p7 as any).signers[0] as any).authenticatedAttributesAsn1 as forge.asn1.Asn1
  const rawSignedAttrsDer   = Buffer.from(forge.asn1.toDer(signedAttrsAsn1).getBytes(), 'binary')
  const signedAttrsDer      = rawSignedAttrsDer[0] === 0xa0
    ? Buffer.concat([Buffer.from([0x31]), rawSignedAttrsDer.slice(1)])
    : rawSignedAttrsDer

  const cmsDer = Buffer.from(forge.asn1.toDer(p7.toAsn1()).getBytes(), 'binary')

  return {
    signedAttrsDer, cmsDer, prePreparedPdf, byteRange,
    signingTimestamp: timestamp,
    pendingSlotDataJson: JSON.stringify(allSlotData),
  }
}

// ---------------------------------------------------------------------------
// Public: embed the client's RSA signature bytes into the pre-prepared PDF
// (No changes from original — crypto embedding logic is correct as-is)
// ---------------------------------------------------------------------------
export async function embedClientSignature(
  docId: string,
  signatureB64: string,
  certPem: string,
  prePreparedPdf: Buffer,
  byteRange: number[],
  pendingSlotDataJson: string,
  cmsDerBase64: string,
  signedAttrsDerB64?: string | null,
): Promise<string> {
  const outputPath  = path.join(PDFS_DIR, 'signed', `${docId}.pdf`)
  const sigDataPath = path.join(PDFS_DIR, 'signed', `${docId}.sig.json`)

  const cmsBuf         = Buffer.from(cmsDerBase64, 'base64')
  const mobileSigBytes = Buffer.from(signatureB64, 'base64')
  const sigLen         = mobileSigBytes.length

  const headerLen = sigLen <= 127 ? 2 : sigLen <= 255 ? 3 : 4
  const sigOffset = cmsBuf.length - (headerLen + sigLen)

  const hdrOk =
    cmsBuf[sigOffset] === 0x04 &&
    (sigLen <= 127
      ? cmsBuf[sigOffset + 1] === sigLen
      : sigLen <= 255
        ? cmsBuf[sigOffset + 1] === 0x81 && cmsBuf[sigOffset + 2] === sigLen
        : cmsBuf[sigOffset + 1] === 0x82 &&
          cmsBuf[sigOffset + 2] === (sigLen >> 8) &&
          cmsBuf[sigOffset + 3] === (sigLen & 0xff))

  if (!hdrOk) {
    throw new Error(
      `CMS signature OCTET STRING header not found at expected offset ${sigOffset}. ` +
      `Ensure server and mobile both use the same RSA key size.`,
    )
  }

  const cmsBuffer = Buffer.from(cmsBuf)
  mobileSigBytes.copy(cmsBuffer, sigOffset + headerLen)

  const placeholderLength = byteRange[2] - byteRange[1] - 2
  if (cmsBuffer.length * 2 > placeholderLength) {
    throw new Error(`CMS (${cmsBuffer.length * 2} hex) exceeds placeholder (${placeholderLength})`)
  }

  let hexSignature = cmsBuffer.toString('hex')
  hexSignature += '0'.repeat(placeholderLength - hexSignature.length)

  const signedPdf = Buffer.concat([
    prePreparedPdf.slice(0, byteRange[1]),
    Buffer.from(`<${hexSignature}>`),
    prePreparedPdf.slice(byteRange[2]),
  ])

  fs.writeFileSync(outputPath, signedPdf)

  const allSlotData: SlotSigData[] = JSON.parse(pendingSlotDataJson)
  const slotEntry = allSlotData.find(s => s.certificate === certPem)
  if (slotEntry) {
    slotEntry.signature = signatureB64
    if (signedAttrsDerB64) slotEntry.signedAttrsDer = signedAttrsDerB64
  }
  fs.writeFileSync(sigDataPath, JSON.stringify(allSlotData, null, 2))

  return outputPath
}

// ---------------------------------------------------------------------------
// Public: verify (unchanged from original)
// ---------------------------------------------------------------------------
export interface VerifyResult {
  valid: boolean
  signer?: string
  organization?: string
  timestamp?: string
  certExpires?: Date
  slotLabel?: string
  reason: string | null
}

export async function verifySignature(docId: string): Promise<VerifyResult[]> {
  const sigDataPath = path.join(PDFS_DIR, 'signed', `${docId}.sig.json`)

  if (!fs.existsSync(sigDataPath)) {
    return [{ valid: false, reason: 'No signature data found for this document' }]
  }

  try {
    const raw          = JSON.parse(fs.readFileSync(sigDataPath, 'utf8'))
    const sigDataArray: SlotSigData[] = Array.isArray(raw) ? raw : [raw]

    return sigDataArray
      .sort((a, b) => a.slotIndex - b.slotIndex)
      .map(sigData => {
        try {
          const cert      = forge.pki.certificateFromPem(sigData.certificate)
          const publicKey = cert.publicKey as forge.pki.rsa.PublicKey
          const md        = forge.md.sha256.create()

          if (sigData.signedAttrsDer) {
            md.update(Buffer.from(sigData.signedAttrsDer, 'base64').toString('binary'))
          } else {
            md.update(forge.util.hexToBytes(sigData.docHash))
          }

          const signatureBytes = forge.util.decode64(sigData.signature)
          const valid = publicKey.verify(md.digest().bytes(), signatureBytes)
          return {
            valid,
            signer:       sigData.fullName || cert.subject.getField('CN')?.value || 'Unknown',
            organization: sigData.position  || cert.subject.getField('O')?.value  || '',
            timestamp:    sigData.timestamp,
            certExpires:  cert.validity.notAfter,
            slotLabel:    SIGNATURE_SLOTS[sigData.slotIndex]?.label ?? `Signer ${sigData.slotIndex + 1}`,
            reason:       valid ? null : 'Signature verification failed',
          }
        } catch (e) {
          return { valid: false, reason: (e as Error).message }
        }
      })
  } catch (e) {
    return [{ valid: false, reason: (e as Error).message }]
  }
}