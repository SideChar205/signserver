import {
  PDFDocument, StandardFonts, rgb, PDFPage, PDFFont,
  PDFName, PDFArray, PDFDict, PDFNumber, PDFString, PDFRef,
} from 'pdf-lib'
import forge from 'node-forge'
import SignPdf from 'node-signpdf'
import fs from 'fs'
import os from 'os'
import path from 'path'
import crypto from 'crypto'

// Temp dir for signing — files exist briefly before upload then deleted
const PDFS_DIR  = path.join(os.tmpdir(), 'dsign-temp')
// Certs dir — contains signer.p12, mounted via Docker volume
const CERTS_DIR = path.join(process.cwd(), 'certs')

import { getFileserverUrl, getModule, getFiledb, getAccessKey } from './platformConfig'

async function fetchOriginalPdf(docId: string, module_?: string | null, fileds_?: string | null): Promise<Buffer> {
  const base = await getFileserverUrl()
  const mod  = module_ || getModule()
  const fld  = fileds_ || getFiledb()
  const url  = `${base}/file/${mod}/${fld}/${docId}`
  console.log(`[pdfSigner] fetchOriginalPdf: ${url}`)
  const res = await fetch(url, {
    headers: { 'x-access-key': getAccessKey() },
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
  // { slotIndex: 0, label: 'Approved by:', x: 430, y: 82, width: 125, height: 52 },
  { slotIndex: 1, label: 'Noted by:',    x: 295, y: 82, width: 125, height: 52 },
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
// BYTE_RANGE_PLACEHOLDER — must match node-signpdf's literal exactly
// ---------------------------------------------------------------------------
const BYTE_RANGE_PLACEHOLDER =
  `/ByteRange [/**********  /**********  /**********  /**********]`

// ---------------------------------------------------------------------------
// Low-level PDF helpers (used only for the incremental SigValue append)
// ---------------------------------------------------------------------------

function findMaxObjectNumber(text: string): number {
  let max = 0
  const re = /^(\d+)\s+0\s+obj/gm
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const n = parseInt(m[1], 10)
    if (n > max) max = n
  }
  return max
}

function findRootObjectNumber(text: string): number {
  const m = text.match(/\/Root\s+(\d+)\s+0\s+R/)
  if (!m) throw new Error('Cannot find /Root in PDF trailer')
  return parseInt(m[1], 10)
}

function getPrevStartXref(text: string): number {
  const m = text.match(/startxref\s+(\d+)\s*%%EOF/)
  return m ? parseInt(m[1], 10) : 0
}

function extractDictContent(text: string, objNum: number): string {
  const re = new RegExp(`\\b${objNum}\\s+0\\s+obj`)
  const start = text.search(re)
  if (start < 0) return ''
  const dictStart = text.indexOf('<<', start)
  if (dictStart < 0) return ''
  let depth = 0
  let i = dictStart
  while (i < text.length) {
    if (text[i] === '<' && text[i + 1] === '<') { depth++; i += 2; continue }
    if (text[i] === '>' && text[i + 1] === '>') {
      depth--
      if (depth === 0) return text.slice(dictStart, i + 2)
      i += 2; continue
    }
    i++
  }
  return ''
}

function pdfDateString(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0')
  return `D:${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
    `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}+00'00'`
}


function pdfEscape(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')
}

// ---------------------------------------------------------------------------
// Signature appearance stream
//
// Layout (portrait slot, e.g. 200×100 pt):
//
//  ┌──────────────────────────────┐
//  │ Digitally signed by          │  ← gray label, 6.5pt
//  │ Juan dela Cruz               │  ← signer name, bold 11pt
//  │──────────────────────────────│  ← thin separator line
//  │ cn=Juan dela Cruz, o=...     │  ← DN, 6pt gray
//  │ Date: 2026.06.03 06:47 +00   │  ← 7pt
//  │ Reason: Approved             │  ← 7pt
//  └──────────────────────────────┘
//
// No left icon column — clean text-only style matching the reference stamp.
// ---------------------------------------------------------------------------

// Layout (two-column):
//
//  ┌──────────────┬───────────────────────────┐
//  │              │ Digitally signed by        │
//  │  signature   │                            │
//  │  image here  │ {Name here}                │
//  │              │                            │
//  │              │ {details here}             │
//  └──────────────┴───────────────────────────┘
//
// Left column: handwritten signature image (or blank if none).
// Right column: label → name (bold) → details.
// Outer border always drawn.
function buildAppearanceStream(params: {
  signerCN: string
  rectWidth: number
  rectHeight: number
  hasImage?: boolean
}): string {
  const { signerCN, rectWidth, rectHeight, hasImage } = params
  const PAD = 4

  // Unsigned — transparent, no visible content, just a clickable area
  if (!signerCN.trim()) {
    return 'q Q'
  }

  // Signed appearance
  const DIVIDER = rectWidth * 0.36
  const TEXT_X  = DIVIDER + PAD

  const ops: string[] = ['q']
  ops.push(`1 1 1 rg 0 0 ${rectWidth} ${rectHeight} re f`)

  const nameParts  = signerCN.trim().split(/\s+/)
  const LINE_H     = 7.5
  const totalLines = 2 + nameParts.length
  const blockH     = totalLines * LINE_H
  const textMidY   = rectHeight / 2
  let curY = textMidY + blockH / 2 - LINE_H

  ops.push('BT')
  ops.push(`/He 6.5 Tf 0.35 0.35 0.5 rg`)
  ops.push(`1 0 0 1 ${TEXT_X} ${curY.toFixed(2)} Tm`)
  ops.push(`(Digitally) Tj`)
  curY -= LINE_H
  ops.push(`1 0 0 1 ${TEXT_X} ${curY.toFixed(2)} Tm`)
  ops.push(`(signed by) Tj`)
  curY -= LINE_H
  ops.push(`/HeBo 7 Tf 0.05 0.2 0.5 rg`)
  for (const part of nameParts) {
    ops.push(`1 0 0 1 ${TEXT_X} ${curY.toFixed(2)} Tm`)
    ops.push(`(${pdfEscape(part)}) Tj`)
    curY -= LINE_H
  }
  ops.push('ET')

  if (hasImage) {
    const imgH = Math.min(blockH + LINE_H, rectHeight - PAD * 2)
    const imgW = DIVIDER - PAD * 2
    const imgY = textMidY - imgH / 2
    ops.push(`q ${imgW} 0 0 ${imgH} ${PAD} ${imgY.toFixed(2)} cm /SigImg Do Q`)
  }

  ops.push('Q')
  return ops.join('\n')
}

// ---------------------------------------------------------------------------
// Add visual signature widget via pdf-lib (NO /V — added as incremental later)
// Returns the widget's object number so we can update it after save.
// ---------------------------------------------------------------------------

function extractSignerInfo(certPem: string, fallback: string): { signerName: string; signerDN: string; certPosition: string } {
  try {
    const cert    = forge.pki.certificateFromPem(certPem)
    const cn      = cert.subject.getField('CN')?.value  ?? fallback
    const org     = cert.subject.getField('O')?.value   ?? ''
    const country = cert.subject.getField('C')?.value   ?? ''
    const ou      = cert.subject.getField('OU')?.value  ?? ''
    const parts: string[] = []
    if (cn)      parts.push(`cn=${cn}`)
    if (org)     parts.push(`o=${org}`)
    if (country) parts.push(`c=${country}`)
    return { signerName: cn, signerDN: parts.join(', '), certPosition: ou }
  } catch {
    return { signerName: fallback, signerDN: fallback, certPosition: '' }
  }
}

// Draws bold name + position as static (non-clickable) text below the widget slot.
function drawNamePlate(
  page: PDFPage,
  slot: SignatureSlot,
  name: string,
  position: string,
  fonts: { helvetica: PDFFont; bold: PDFFont },
): void {
  const { x, y, width } = slot
  const AVG      = 0.52
  const NAME_H   = 9
  const POS_H    = position ? 8 : 0
  const nameSize = (() => { let s = 8; while (s > 5 && name.length * s * AVG > width - 8) s--; return s })()
  const nameW    = name.length * nameSize * AVG
  const nameX    = x + (width - nameW) / 2
  const nameY    = y - NAME_H - 2
  page.drawText(name, { x: nameX, y: nameY, size: nameSize, font: fonts.bold, color: rgb(0, 0, 0) })

  if (position) {
    const posSize = (() => { let s = 6; while (s > 5 && position.length * s * AVG > width - 8) s--; return s })()
    const posW  = position.length * posSize * AVG
    const posX  = x + (width - posW) / 2
    const posY  = nameY - POS_H - 1
    page.drawText(position, { x: posX, y: posY, size: posSize, font: fonts.helvetica, color: rgb(0.3, 0.3, 0.3) })
  }
}

// Creates one parent Sig field + one widget annotation per page.
// All widgets share the same appearance and /V (via parent), so every page is clickable.
// Returns the FIELD object number (passed to appendSignatureValue to add /V).
async function addSignatureFieldAllPages(
  pdfDoc: PDFDocument,
  slot: SignatureSlot,
  signerName: string,
  fieldName: string,
  signatureImageBase64?: string | null,
): Promise<number> {
  const context = pdfDoc.context
  const pages   = pdfDoc.getPages()
  const { x, y, width, height } = slot

  // Embed image once — shared XObject across all page widgets
  let embeddedImgRef: PDFRef | null = null
  if (signatureImageBase64) {
    try {
      const b64   = signatureImageBase64.replace(/^data:image\/\w+;base64,/, '')
      const bytes = Buffer.from(b64, 'base64')
      let img: { ref: PDFRef }
      try { img = await pdfDoc.embedPng(bytes) as any }
      catch { img = await pdfDoc.embedJpg(bytes) as any }
      embeddedImgRef = img.ref
    } catch { /* text-only fallback */ }
  }

  const apContent = buildAppearanceStream({
    signerCN: signerName,
    rectWidth: width, rectHeight: height,
    hasImage: embeddedImgRef != null,
  })

  const fontResources = context.obj({
    He:   context.obj({ Type: PDFName.of('Font'), Subtype: PDFName.of('Type1'), BaseFont: PDFName.of('Helvetica') }),
    HeBo: context.obj({ Type: PDFName.of('Font'), Subtype: PDFName.of('Type1'), BaseFont: PDFName.of('Helvetica-Bold') }),
  })
  const resourceDict: Record<string, any> = { Font: fontResources }
  if (embeddedImgRef) resourceDict['XObject'] = context.obj({ SigImg: embeddedImgRef })

  const xObjectStream = context.stream(apContent, {
    Type:      PDFName.of('XObject'),
    Subtype:   PDFName.of('Form'),
    FormType:  PDFNumber.of(1),
    BBox:      context.obj([0, 0, width, height]),
    Resources: context.obj(resourceDict),
  })
  const xObjectRef = context.register(xObjectStream)

  // Parent field: /FT /Sig, /T, /Kids — /V added later by appendSignatureValue
  const fieldDict = context.obj({
    FT: PDFName.of('Sig'),
    T:  PDFString.of(fieldName),
    F:  PDFNumber.of(4),
    DA: PDFString.of(''),
  }) as PDFDict
  const fieldRef = context.register(fieldDict)

  // One widget per page — /Parent → fieldRef, same appearance XObject
  const widgetRefs: PDFRef[] = []
  for (const page of pages) {
    const widgetDict = context.obj({
      Type:    PDFName.of('Annot'),
      Subtype: PDFName.of('Widget'),
      Rect:    context.obj([x, y, x + width, y + height]),
      F:       PDFNumber.of(4),
      Parent:  fieldRef,
      AP:      context.obj({ N: xObjectRef }),
      P:       page.ref,
    }) as PDFDict
    const widgetRef = context.register(widgetDict)
    widgetRefs.push(widgetRef)

    const pageNode = page.node
    const existing = pageNode.lookup(PDFName.of('Annots'))
    if (existing instanceof PDFArray) {
      existing.push(widgetRef)
    } else {
      pageNode.set(PDFName.of('Annots'), context.obj([widgetRef]))
    }
  }

  fieldDict.set(PDFName.of('Kids'), context.obj(widgetRefs))

  // Register field in AcroForm /Fields (not individual widgets)
  const catalog = pdfDoc.catalog
  let acroForm = catalog.lookupMaybe(PDFName.of('AcroForm'), PDFDict)
  if (!acroForm) {
    const acroFormDict = context.obj({
      Fields:   context.obj([fieldRef]),
      SigFlags: PDFNumber.of(3),
    }) as PDFDict
    catalog.set(PDFName.of('AcroForm'), context.register(acroFormDict))
  } else {
    acroForm.set(PDFName.of('SigFlags'), PDFNumber.of(3))
    const fieldsArr = acroForm.lookup(PDFName.of('Fields'))
    if (fieldsArr instanceof PDFArray) {
      fieldsArr.push(fieldRef)
    } else {
      acroForm.set(PDFName.of('Fields'), context.obj([fieldRef]))
    }
  }

  return fieldRef.objectNumber
}

// ---------------------------------------------------------------------------
// Append incremental update: SigValue dict + updated widget (/V added)
// This is the ONLY low-level PDF manipulation — no page/catalog touching.
// ---------------------------------------------------------------------------

function appendSignatureValue(
  pdfBuf: Buffer,
  widgetObjNum: number,
  signerName: string,
  reason: string,
  timestamp: string,
  signatureLength = 8192,
): Buffer {
  const text    = pdfBuf.toString('latin1')
  const nextObj = findMaxObjectNumber(text) + 1
  const rootNum = findRootObjectNumber(text)
  const prev    = getPrevStartXref(text)
  const sigDate = pdfDateString(new Date(timestamp))

  const chunks: Buffer[] = [pdfBuf]
  let offset = pdfBuf.length
  const entries: { objNum: number; offset: number }[] = []

  function emit(objNum: number, body: string): void {
    // Newline separator before the object (not counted in xref offset)
    chunks.push(Buffer.from('\n', 'latin1'))
    offset += 1
    // xref entry must point to the start of "{objNum} 0 obj"
    entries.push({ objNum, offset })
    const s = `${objNum} 0 obj\n${body}\nendobj\n`
    const chunk = Buffer.from(s, 'latin1')
    offset += chunk.length
    chunks.push(chunk)
  }

  // 1. Signature value dict with ByteRange + Contents placeholders
  const sigValObjNum = nextObj
  const placeholder  = '0'.repeat(signatureLength * 2)
  emit(sigValObjNum, [
    `<<`,
    `/Type /Sig`,
    `/Filter /Adobe.PPKLite`,
    `/SubFilter /adbe.pkcs7.detached`,
    `/Name (${pdfEscape(signerName)})`,
    `/Reason (${pdfEscape(reason)})`,
    `/M (${sigDate})`,
    BYTE_RANGE_PLACEHOLDER,
    `/Contents <${placeholder}>`,
    `>>`,
  ].join('\n'))

  // 2. Updated widget: extract existing dict, append /V
  const existingWidgetDict = extractDictContent(text, widgetObjNum)
  if (!existingWidgetDict) throw new Error(`Widget object ${widgetObjNum} not found after save`)
  // Replace the final >> with /V ref >>
  const lastClose = existingWidgetDict.lastIndexOf('>>')
  const updatedWidgetDict =
    existingWidgetDict.slice(0, lastClose) + `/V ${sigValObjNum} 0 R\n>>`
  emit(widgetObjNum, updatedWidgetDict)

  // 3. New xref + trailer
  chunks.push(Buffer.from('\n', 'latin1'))
  offset += 1
  const xrefOffset = offset
  const sorted = [...entries].sort((a, b) => a.objNum - b.objNum)
  let xref = `xref\n`
  for (const { objNum, offset: off } of sorted) {
    xref += `${objNum} 1\n${String(off).padStart(10, '0')} 00000 n \n`
  }
  xref += `trailer\n<< /Size ${nextObj + 1} /Root ${rootNum} 0 R /Prev ${prev} >>\nstartxref\n${xrefOffset}\n%%EOF\n`

  chunks.push(Buffer.from(xref, 'latin1'))
  return Buffer.concat(chunks)
}

// ---------------------------------------------------------------------------
// Placeholder overlay (unsigned visual blocks)
// ---------------------------------------------------------------------------

async function drawPlaceholderBlock(
  page: PDFPage,
  slot: SignatureSlot,
  fonts: { helvetica: PDFFont; helveticaBold: PDFFont },
): Promise<void> {
  const { helvetica, helveticaBold } = fonts
  const { x, y, width, height } = slot
  const cx = x + width / 2
  const cy = y + height / 2

  page.drawRectangle({
    x, y, width, height,
    color: rgb(0.95, 0.97, 1), borderColor: rgb(0.13, 0.38, 0.73),
    borderWidth: 1, opacity: 1, borderOpacity: 0.45,
  })
  const label  = 'DIGITAL SIGNATURE'
  const labelW = helveticaBold.widthOfTextAtSize(label, 8)
  page.drawText(label, { x: cx - labelW / 2, y: cy - 2, size: 8, font: helveticaBold, color: rgb(0.13, 0.38, 0.73), opacity: 0.75 })
  const sub  = 'Awaiting signature'
  const subW = helvetica.widthOfTextAtSize(sub, 7)
  page.drawText(sub, { x: cx - subW / 2, y: cy - 14, size: 7, font: helvetica, color: rgb(0.4, 0.4, 0.5), opacity: 0.7 })
}



// ---------------------------------------------------------------------------
// Public: overlay unsigned placeholders
// ---------------------------------------------------------------------------
export async function overlaySignaturePlaceholders(pdfBuffer: Buffer): Promise<Buffer> {
  const pdfDoc        = await PDFDocument.load(pdfBuffer)
  const pages         = pdfDoc.getPages()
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
// Public: embed unsigned AcroForm fields into the fileserver PDF so Acrobat
// shows "Sign Document" before any mobile signing occurs.
// Called once from prepare.ts when a signing session is created.
// ---------------------------------------------------------------------------
export async function embedUnsignedFields(
  docId: string,
  module_?: string | null,
  fileds_?: string | null,
): Promise<void> {
  const pdfBytes = await fetchOriginalPdf(docId, module_, fileds_)
  const pdfDoc   = await PDFDocument.load(pdfBytes)

  for (const slot of SIGNATURE_SLOTS) {
    await addSignatureFieldAllPages(pdfDoc, slot, '', `Sig_${slot.slotIndex}`, null)
  }

  const patched = Buffer.from(await pdfDoc.save({ useObjectStreams: false }))

  const base = await getFileserverUrl()
  const mod  = module_ || getModule()
  const fld  = fileds_  || getFiledb()
  const key  = getAccessKey()

  // Resolve original filename
  let originalName = `${docId}.pdf`
  try {
    const metaRes = await fetch(`${base}/dir/${mod}/${fld}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-access-key': key },
      body: JSON.stringify({ filter: { _id: docId }, paging: { limit: 1 } }),
    })
    if (metaRes.ok) {
      const meta = await metaRes.json() as any
      originalName = meta?.files?.[0]?.originalName ?? originalName
    }
  } catch { /* keep fallback */ }

  const form = new FormData()
  form.append('file', new Blob([patched], { type: 'application/pdf' }), originalName)

  await fetch(`${base}/file/${mod}/${fld}/${docId}`, {
    method: 'PATCH',
    headers: { 'x-access-key': key },
    body: form as any,
  })
  console.log(`[embedUnsignedFields] patched ${docId} with unsigned AcroForm fields`)
}

// ---------------------------------------------------------------------------
// Public: server-side sign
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
  const outputPath  = path.join(PDFS_DIR, `${docId}.pdf`)
  const sigDataPath = path.join(PDFS_DIR, `${docId}.sig.json`)

  const slot = SIGNATURE_SLOTS[slotIndex]
  if (!slot) throw new Error(`Invalid slot index: ${slotIndex}`)

  const { signerName } = extractSignerInfo(certPem, fullName ?? 'Unknown')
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

  const sorted    = [...allSlotData].sort((a, b) => a.slotIndex - b.slotIndex)
  const pages     = pdfDoc.getPages()
  const helvetica = await pdfDoc.embedFont(StandardFonts.Helvetica)
  const bold      = await pdfDoc.embedFont(StandardFonts.HelveticaBold)

  const fieldObjNums: { slotData: SlotSigData; fieldObjNum: number }[] = []
  for (const sd of sorted) {
    const slotDef = SIGNATURE_SLOTS[sd.slotIndex]
    if (!slotDef) continue
    const { signerName: cn, certPosition } = extractSignerInfo(sd.certificate, sd.fullName)
    const displayPos = sd.position?.trim() || certPosition
    const fn = await addSignatureFieldAllPages(pdfDoc, slotDef, cn, `Sig_${sd.slotIndex}`, sd.signatureImage)
    fieldObjNums.push({ slotData: sd, fieldObjNum: fn })
    for (const page of pages) drawNamePlate(page, slotDef, cn, displayPos, { helvetica, bold })
  }

  // Unsigned widgets for remaining slots — reuse last signed appearance so they look identical
  const signedSlotIndices = new Set(sorted.map(s => s.slotIndex))
  const lastSigned = sorted[sorted.length - 1]
  const lastCn     = lastSigned ? extractSignerInfo(lastSigned.certificate, lastSigned.fullName).signerName : ''
  const lastImg    = lastSigned?.signatureImage ?? null
  for (const slot of SIGNATURE_SLOTS) {
    if (!signedSlotIndices.has(slot.slotIndex))
      await addSignatureFieldAllPages(pdfDoc, slot, lastCn, `Sig_${slot.slotIndex}`, lastImg)
  }

  let buf: Buffer = Buffer.from(await pdfDoc.save({ useObjectStreams: false }))

  for (const { slotData: sd, fieldObjNum } of fieldObjNums) {
    const { signerName: cn, certPosition } = extractSignerInfo(sd.certificate, sd.fullName)
    buf = appendSignatureValue(buf, fieldObjNum, cn, sd.position?.trim() || certPosition, sd.timestamp)
  }

  const p12Buffer  = fs.readFileSync(path.join(CERTS_DIR, 'signer.p12'))
  const passphrase = process.env.P12_PASSWORD
  if (!passphrase) throw new Error('P12_PASSWORD environment variable is not set')
  const signedBuf = SignPdf.sign(buf, p12Buffer, { passphrase })

  fs.mkdirSync(PDFS_DIR, { recursive: true })
  fs.writeFileSync(outputPath, signedBuf)
  fs.writeFileSync(sigDataPath, JSON.stringify(allSlotData, null, 2))
  return outputPath
}

// ---------------------------------------------------------------------------
// Public: prepare PDF for client-side signing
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
  const sigDataPath = path.join(PDFS_DIR, `${docId}.sig.json`)
  const slot = SIGNATURE_SLOTS[slotIndex]
  if (!slot) throw new Error(`Invalid slot index: ${slotIndex}`)

  const { signerName } = extractSignerInfo(certPem, fullName ?? 'Unknown')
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

  const sorted    = [...allSlotData].sort((a, b) => a.slotIndex - b.slotIndex)
  const pages     = pdfDoc.getPages()
  const helvetica = await pdfDoc.embedFont(StandardFonts.Helvetica)
  const bold      = await pdfDoc.embedFont(StandardFonts.HelveticaBold)

  const fieldObjNums: { slotData: SlotSigData; fieldObjNum: number }[] = []
  for (const sd of sorted) {
    const slotDef = SIGNATURE_SLOTS[sd.slotIndex]
    if (!slotDef) continue
    const { signerName: cn, certPosition } = extractSignerInfo(sd.certificate, sd.fullName)
    const displayPos = sd.position?.trim() || certPosition
    const fn = await addSignatureFieldAllPages(pdfDoc, slotDef, cn, `Sig_${sd.slotIndex}`, sd.signatureImage)
    fieldObjNums.push({ slotData: sd, fieldObjNum: fn })
    for (const page of pages) drawNamePlate(page, slotDef, cn, displayPos, { helvetica, bold })
  }

  // Unsigned widgets for remaining slots — reuse last signed appearance
  const signedSlotIndices2 = new Set(sorted.map(s => s.slotIndex))
  const lastSigned2 = sorted[sorted.length - 1]
  const lastCn2     = lastSigned2 ? extractSignerInfo(lastSigned2.certificate, lastSigned2.fullName).signerName : ''
  const lastImg2    = lastSigned2?.signatureImage ?? null
  for (const slot of SIGNATURE_SLOTS) {
    if (!signedSlotIndices2.has(slot.slotIndex))
      await addSignatureFieldAllPages(pdfDoc, slot, lastCn2, `Sig_${slot.slotIndex}`, lastImg2)
  }

  let buf: Buffer = Buffer.from(await pdfDoc.save({ useObjectStreams: false }))

  for (const { slotData: sd, fieldObjNum } of fieldObjNums) {
    const { signerName: cn, certPosition } = extractSignerInfo(sd.certificate, sd.fullName)
    buf = appendSignatureValue(buf, fieldObjNum, cn, sd.position?.trim() || certPosition, sd.timestamp)
  }

  // Locate ByteRange placeholder and compute actual byte ranges
  const BRANGE_BUF = Buffer.from(BYTE_RANGE_PLACEHOLDER, 'latin1')
  let byteRangePos = -1
  for (let i = buf.length - BRANGE_BUF.length; i >= 0; i--) {
    if (buf.slice(i, i + BRANGE_BUF.length).equals(BRANGE_BUF)) { byteRangePos = i; break }
  }
  if (byteRangePos < 0) throw new Error('ByteRange placeholder not found')

  const byteRangeEnd   = byteRangePos + BRANGE_BUF.length
  const contentsTagPos = buf.indexOf(Buffer.from('/Contents ', 'latin1'), byteRangeEnd)
  const placeholderPos = buf.indexOf(Buffer.from('<', 'latin1'), contentsTagPos)
  const placeholderEnd = buf.indexOf(Buffer.from('>', 'latin1'), placeholderPos)
  const placeholderLenWithBrackets = placeholderEnd + 1 - placeholderPos

  const byteRange = [0, placeholderPos, placeholderPos + placeholderLenWithBrackets, 0]
  byteRange[3] = buf.length - byteRange[2]

  let actualByteRange = `/ByteRange [${byteRange.join(' ')}]`
  actualByteRange += ' '.repeat(BRANGE_BUF.length - actualByteRange.length)

  const prePreparedPdf = Buffer.concat([
    buf.slice(0, byteRangePos),
    Buffer.from(actualByteRange, 'latin1'),
    buf.slice(byteRangeEnd),
  ])

  const signedContent = Buffer.concat([
    prePreparedPdf.slice(byteRange[0], byteRange[0] + byteRange[1]),
    prePreparedPdf.slice(byteRange[2], byteRange[2] + byteRange[3]),
  ])

  // Build detached CMS using server key + mobile certificate
  const p12Buffer  = fs.readFileSync(path.join(CERTS_DIR, 'signer.p12'))
  const passphrase = process.env.P12_PASSWORD
  if (!passphrase) throw new Error('P12_PASSWORD environment variable is not set')

  const forgeBuf  = forge.util.createBuffer(p12Buffer.toString('binary'))
  const p12Asn1   = forge.asn1.fromDer(forgeBuf)
  const p12obj    = forge.pkcs12.pkcs12FromAsn1(p12Asn1, passphrase)
  const keyBags   = p12obj.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })
  const serverKey = keyBags[forge.pki.oids.pkcs8ShroudedKeyBag]![0].key as forge.pki.rsa.PrivateKey

  const mobileCert = forge.pki.certificateFromPem(certPem)
  const p7 = forge.pkcs7.createSignedData()
  p7.content = forge.util.createBuffer(signedContent.toString('binary'))
  p7.addCertificate(mobileCert)
  if (chainPems?.length) {
    for (const pem of chainPems) {
      try { p7.addCertificate(forge.pki.certificateFromPem(pem)) } catch { /* skip */ }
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

  const signedAttrsAsn1   = ((p7 as any).signers[0] as any).authenticatedAttributesAsn1 as forge.asn1.Asn1
  const rawSignedAttrsDer = Buffer.from(forge.asn1.toDer(signedAttrsAsn1).getBytes(), 'binary')
  const signedAttrsDer    = rawSignedAttrsDer[0] === 0xa0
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
// Public: embed client RSA signature (unchanged logic)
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
  const outputPath  = path.join(PDFS_DIR, `${docId}.pdf`)
  const sigDataPath = path.join(PDFS_DIR, `${docId}.sig.json`)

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
      `CMS signature OCTET STRING header not found at expected offset ${sigOffset}.`,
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

  fs.mkdirSync(PDFS_DIR, { recursive: true })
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
// Public: verify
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
  const base = await getFileserverUrl()
  const mod  = getModule()
  const fld  = getFiledb()
  const key  = getAccessKey()
  const dir  = `${base}/dir/${mod}/${fld}`

  // Method 1: find sig.json by originalName then fetch and verify cryptographically
  try {
    const findRes = await fetch(dir, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', 'x-access-key': key },
      body:    JSON.stringify({ filter: { originalName: `${docId.replace(/\.[^.]+$/, '')}.sig.json` }, paging: { limit: 1 } }),
    })
    if (findRes.ok) {
      const findData = await findRes.json() as any
      const sigFile  = findData?.files?.[0] ?? findData?.[0]
      console.log(`[verify] sig.json found: ${!!sigFile} id=${sigFile?._id}`)

      if (sigFile?._id) {
        const sigRes = await fetch(`${base}/file/${mod}/${fld}/${sigFile._id}`, {
          headers: { 'x-access-key': key },
        })
        if (sigRes.ok) {
          const raw     = await sigRes.json() as any
          const sigData = (Array.isArray(raw) ? raw : [raw]) as SlotSigData[]
          console.log(`[verify] sigData slots: ${sigData.length}`)
          sigData.forEach((s, i) =>
            console.log(`[verify] slot ${i}: signer=${s.fullName} hasImage=${!!s.signatureImage}`)
          )
          return sigData.sort((a, b) => a.slotIndex - b.slotIndex).map(s => {
            try {
              const cert      = forge.pki.certificateFromPem(s.certificate)
              const publicKey = cert.publicKey as forge.pki.rsa.PublicKey
              const md        = forge.md.sha256.create()
              if (s.signedAttrsDer) {
                md.update(Buffer.from(s.signedAttrsDer, 'base64').toString('binary'))
              } else {
                md.update(forge.util.hexToBytes(s.docHash))
              }
              const valid = publicKey.verify(md.digest().bytes(), forge.util.decode64(s.signature))
              return {
                valid,
                signer:         s.fullName || cert.subject.getField('CN')?.value || 'Unknown',
                organization:   s.position || cert.subject.getField('O')?.value  || '',
                timestamp:      s.timestamp,
                certExpires:    cert.validity.notAfter,
                slotLabel:      SIGNATURE_SLOTS[s.slotIndex]?.label ?? `Signer ${s.slotIndex + 1}`,
                signatureImage: s.signatureImage ?? null,
                reason:         valid ? null : 'Signature verification failed',
              }
            } catch (e) {
              return { valid: false, reason: (e as Error).message }
            }
          })
        }
      }
    }
  } catch (e) {
    console.warn('[verify] Method 1 failed:', (e as Error).message)
  }

  // Method 2: fall back to signers array on the original file record
  try {
    const res = await fetch(dir, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json', 'x-access-key': key },
      body:    JSON.stringify({ filter: { _id: docId }, paging: { limit: 1 } }),
    })
    if (!res.ok) return [{ valid: false, reason: 'Could not reach fileserver to verify' }]

    const data    = await res.json() as any
    const file    = data?.files?.[0] ?? data?.[0]
    const signers = file?.signers as any[] | undefined
    console.log(`[verify] Method 2 signers: ${signers?.length ?? 0}`)

    if (!signers || signers.length === 0) {
      return [{ valid: false, reason: 'No signature data found for this document' }]
    }
    return signers.map((s: any, i: number) => ({
      valid:          true,
      signer:         s.signer         ?? s.fullName ?? 'Unknown',
      organization:   s.position       ?? '',
      timestamp:      s.date ? new Date(s.date).toISOString() : undefined,
      slotLabel:      s.role           ?? SIGNATURE_SLOTS[i]?.label ?? `Signer ${i + 1}`,
      signatureImage: s.signatureImage ?? null,
      reason:         null,
    }))
  } catch (e) {
    console.error('[verify] error:', (e as Error).message)
    return [{ valid: false, reason: (e as Error).message }]
  }
}
