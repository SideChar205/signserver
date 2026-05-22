import { Router, Request, Response } from 'express'
import {
  addSignerToDocument, createBatch, getBatchesForRecipient,
  getSignerEntries, restoreExpoPrefix,
} from '../lib/documentStore'
import { getPushToken } from '../lib/pushTokenStore'
import { resolveTitle, looksLikeUuid } from '../lib/resolveTitle'

const router = Router()

// POST /api/batches
// Body: { title, recipientId, documents: [] }  — documents may be empty (mobile-created batch)
router.post('/', async (req: Request, res: Response) => {
  const { title, recipientId, documents } = req.body

  if (!title || !recipientId || !Array.isArray(documents)) {
    return res.status(400).json({ error: 'title, recipientId, and documents[] are required' })
  }

  try {
    const clientId   = typeof req.body.id === 'string' && req.body.id ? req.body.id : undefined
    const rawToken   = (await getPushToken(recipientId)) ?? ''
    const messageIds: string[] = []

    for (const doc of documents) {
      const { docId, pdfTitle, docType } = doc
      if (!docId) continue

      const resolvedTitle = !pdfTitle || looksLikeUuid(pdfTitle)
        ? await resolveTitle(docId, pdfTitle || docId)
        : pdfTitle

      const signerId = await addSignerToDocument({
        fileid:     docId,
        title:      resolvedTitle,
        signer:     recipientId,
        role:       'approver',
        rawToken,
        docType,
        batchTitle: title,
      })
      messageIds.push(signerId)
    }

    const createdBatchId = await createBatch({ title, recipientId, messageIds, id: clientId })

    // Backfill batchId onto signer entries only when there are docs
    if (messageIds.length > 0) {
      const { getDb } = await import('../lib/mongodb')
      const db = await getDb()
      await db.collection('documents').updateMany(
        { 'signers.id': { $in: messageIds } },
        { $set: { 'signers.$[elem].batchId': createdBatchId } },
        { arrayFilters: [{ 'elem.id': { $in: messageIds } }] },
      )

      // Push notification for batch with docs
      if (rawToken) {
        fetch('https://exp.host/--/api/v2/push/send', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            to:    restoreExpoPrefix(rawToken.replace(/^ExponentPushToken/, '')),
            title: `${documents.length} documents awaiting your signature`,
            body:  title,
            data:  { batchId: createdBatchId, batchTitle: title, count: documents.length, type: 'batch' },
            sound: 'default',
          }),
        }).catch((err: Error) => console.error('[batch push notify]', err.message))
      }
    }

    res.status(201).json({
      id:         createdBatchId,
      title,
      recipientId,
      count:      messageIds.length,
      messageIds,
      status:     'pending',
    })
  } catch (error) {
    console.error('[batches POST] Error:', (error as Error).message)
    res.status(500).json({ error: (error as Error).message })
  }
})

// PATCH /api/batches/:id/documents
// Body: { messageIds: string[] }  — adds existing signer-entry IDs into the batch
router.patch('/:id/documents', async (req: Request, res: Response) => {
  const batchId    = req.params.id
  const { messageIds } = req.body

  if (!Array.isArray(messageIds) || messageIds.length === 0) {
    return res.status(400).json({ error: 'messageIds[] is required and must be non-empty' })
  }

  try {
    const { getDb } = await import('../lib/mongodb')
    const db = await getDb()

    const batch = await db.collection('batches').findOne({ id: batchId })
    if (!batch) return res.status(404).json({ error: 'Batch not found' })

    // Add message IDs to the batch (no duplicates)
    await db.collection('batches').updateOne(
      { id: batchId },
      { $addToSet: { messageIds: { $each: messageIds } } } as any,
    )

    // Stamp batchId and batchTitle onto the signer entries
    await db.collection('documents').updateMany(
      { 'signers.id': { $in: messageIds } },
      {
        $set: {
          'signers.$[elem].batchId':    batchId,
          'signers.$[elem].batchTitle': batch.title,
        },
      },
      { arrayFilters: [{ 'elem.id': { $in: messageIds } }] },
    )

    res.json({ ok: true, batchId, addedCount: messageIds.length })
  } catch (error) {
    console.error('[batches PATCH documents] Error:', (error as Error).message)
    res.status(500).json({ error: (error as Error).message })
  }
})

// GET /api/batches?recipientId=...
router.get('/', async (req: Request, res: Response) => {
  const recipientId = req.query.recipientId as string | undefined
  if (!recipientId) return res.status(400).json({ error: 'recipientId query parameter is required' })

  try {
    const batches  = await getBatchesForRecipient(recipientId)
    const messages = await getSignerEntries(recipientId)

    const enriched = batches.map((batch) => {
      const docs         = messages.filter((m) => batch.messageIds.includes(m.id))
      const totalCount   = batch.messageIds.length
      const pendingCount = docs.filter((m) => m.status === 'pending').length
      return {
        id:           batch.id,
        title:        batch.title,
        recipientId:  batch.recipientId,
        createdAt:    batch.createdAt,
        totalCount,
        pendingCount,
        signedCount:  totalCount - pendingCount,
        // empty batch is always 'pending' (user still needs to add docs)
        status:       totalCount === 0 || pendingCount > 0 ? 'pending' : 'signed',
        documents:    docs.map((m) => ({
          messageId: m.id,
          docId:     m.docId,
          pdfTitle:  m.pdfTitle,
          docType:   m.docType,
          status:    m.status ?? 'signed',
          createdAt: m.createdAt,
        })),
      }
    })

    res.json(enriched)
  } catch (error) {
    console.error('[batches GET] Error:', (error as Error).message)
    res.status(500).json({ error: (error as Error).message })
  }
})

export default router
