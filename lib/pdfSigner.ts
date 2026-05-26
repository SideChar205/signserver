import { PDFDocument, PDFPage, PDFFont, StandardFonts, rgb } from 'pdf-lib'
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

async function drawSlotBlock(
  lastPage: PDFPage,
  slot: SignatureSlot,
  data: SlotSigData,
  fonts: { helvetica: PDFFont; helveticaBold: PDFFont },
  pdfDoc: PDFDocument,
): Promise<void> {
  const { helvetica, helveticaBold } = fonts
  const { x, y, width } = slot
  const cx = x + width / 2

  let displayName = data.fullName
  try {
    const cert = forge.pki.certificateFromPem(data.certificate)
    displayName = cert.subject.getField('CN')?.value ?? data.fullName
  } catch { /* fall back to fullName */ }

  const readableTs = data.timestamp.replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC')

  const labelW = helvetica.widthOfTextAtSize(slot.label, 9)
  lastPage.drawText(slot.label, { x: cx - labelW / 2, y: y + 80, size: 9, font: helvetica })

  const nameW = helveticaBold.widthOfTextAtSize(displayName, 10)
  lastPage.drawText(displayName, { x: cx - nameW / 2, y: y + 30, size: 10, font: helveticaBold })

  if (data.position) {
    const posW = helvetica.widthOfTextAtSize(data.position, 9)
    lastPage.drawText(data.position, { x: cx - posW / 2, y: y + 17, size: 9, font: helvetica, opacity: 0.6 })
  }

  const tsText = `Signed: ${readableTs}`
  const tsW = helvetica.widthOfTextAtSize(tsText, 7)
  lastPage.drawText(tsText, { x: cx - tsW / 2, y: y + 5, size: 7, font: helvetica, opacity: 0.45 })

  if (data.signatureImage) {
    try {
      const base64   = data.signatureImage.replace(/^data:image\/png;base64,/, '')
      const pngBytes = Buffer.from(base64, 'base64')
      const sigImage = await pdfDoc.embedPng(pngBytes)
      const sigW     = Math.max(nameW + 20, 100)
      lastPage.drawImage(sigImage, { x: cx - sigW / 2, y: y + 2, width: sigW, height: 66 })
    } catch (e) {
      console.warn('[drawSlotBlock] Could not embed signature image:', (e as Error).message)
    }
  } else {
    lastPage.drawLine({
      start: { x, y: y + 42 }, end: { x: x + width, y: y + 42 },
      thickness: 0.5, color: rgb(0, 0, 0), opacity: 0.3,
    })
  }
}

function drawSignedFooter(page: PDFPage, signers: SlotSigData[], fonts: { helvetica: PDFFont }): void {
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
    color: rgb(0.95, 0.97, 1), borderColor: rgb(0.13, 0.38, 0.73),
    borderWidth: 1, opacity: 1, borderOpacity: 0.45,
  })

  const ix = cx - 4
  const iy = cy + 18
  lastPage.drawLine({ start: { x: ix, y: iy - 12 }, end: { x: ix + 10, y: iy + 6 }, thickness: 1.5, color: rgb(0.13, 0.38, 0.73), opacity: 0.6 })
  lastPage.drawLine({ start: { x: ix - 2, y: iy - 14 }, end: { x: ix + 3, y: iy - 14 }, thickness: 1.5, color: rgb(0.13, 0.38, 0.73), opacity: 0.6 })

  const label  = 'DIGITAL SIGNATURE'
  const labelW = helveticaBold.widthOfTextAtSize(label, 8)
  lastPage.drawText(label, { x: cx - labelW / 2, y: cy - 2, size: 8, font: helveticaBold, color: rgb(0.13, 0.38, 0.73), opacity: 0.75 })

  const sub  = 'Awaiting signature'
  const subW = helvetica.widthOfTextAtSize(sub, 7)
  lastPage.drawText(sub, { x: cx - subW / 2, y: cy - 14, size: 7, font: helvetica, color: rgb(0.4, 0.4, 0.5), opacity: 0.7 })
}

export async function overlaySignaturePlaceholders(pdfBuffer: Buffer): Promise<Buffer> {
  const pdfDoc   = await PDFDocument.load(pdfBuffer)
  const pages    = pdfDoc.getPages()
  const lastPage = pages[pages.length - 1]
  const helvetica     = await pdfDoc.embedFont(StandardFonts.Helvetica)
  const helveticaBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold)

  for (const slot of SIGNATURE_SLOTS) {
    await drawPlaceholderBlock(lastPage, slot, { helvetica, helveticaBold })
  }

  return Buffer.from(await pdfDoc.save())
}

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
  const lastPage = pages[pages.length - 1]
  const helveticaBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold)
  const helvetica     = await pdfDoc.embedFont(StandardFonts.Helvetica)
  const fonts = { helvetica, helveticaBold }

  const sorted = [...allSlotData].sort((a, b) => a.slotIndex - b.slotIndex)
  for (const slotData of sorted) {
    const slotDef = SIGNATURE_SLOTS[slotData.slotIndex]
    if (slotDef) await drawSlotBlock(lastPage, slotDef, slotData, fonts, pdfDoc)
  }
  for (const pg of pages) drawSignedFooter(pg, sorted, fonts)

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
  const lastPage = pages[pages.length - 1]
  const helveticaBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold)
  const helvetica     = await pdfDoc.embedFont(StandardFonts.Helvetica)
  const fonts = { helvetica, helveticaBold }

  const sorted = [...allSlotData].sort((a, b) => a.slotIndex - b.slotIndex)
  for (const sd of sorted) {
    const slotDef = SIGNATURE_SLOTS[sd.slotIndex]
    if (slotDef) await drawSlotBlock(lastPage, slotDef, sd, fonts, pdfDoc)
  }
  for (const pg of pages) drawSignedFooter(pg, sorted, fonts)

  const annotatedBytes     = await pdfDoc.save({ useObjectStreams: false })
  const pdfWithPlaceholder = plainAddPlaceholder({
    pdfBuffer: Buffer.from(annotatedBytes),
    reason: `Signed by ${signerName}${signerOrg ? ` (${signerOrg})` : ''}`,
    name: signerName,
    signatureLength: 8192,
  })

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
