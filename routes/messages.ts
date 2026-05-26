import { Router, Request, Response } from 'express'
import {
  addSignerToDocument, getSignerEntries,
  updateSignerStatusById, removeSignerEntry,
  updateSignerStatusByDoc, restoreExpoPrefix,
} from '../lib/documentStore'
import { getPushToken } from '../lib/pushTokenStore'
import { resolveTitle, looksLikeUuid } from '../lib/resolveTitle'

const router = Router()

// GET /api/messages?recipientId=...
router.get('/', async (req: Request, res: Response) => {
  const recipientId = req.query.recipientId as string | undefined
  if (!recipientId) return res.status(400).json({ error: 'recipientId query parameter is required' })

  try {
    const entries  = await getSignerEntries(recipientId)
    const messages = entries.map((e) => ({
      _id:         e.id,
      docId:       e.docId,
      pdfTitle:    e.pdfTitle,
      docType:     e.docType,
      module:      e.module,
      fileds:      e.fileds,
      recipientId: e.recipientId ?? e.signer,
      status:      e.status,
      createdAt:   e.createdAt ?? e.date,
      batchId:     e.batchId,
      batchTitle:  e.batchTitle,
    }))
    res.json(messages)
  } catch (error) {
    console.error('[messages GET] Error:', (error as Error).message)
    res.status(500).json({ error: (error as Error).message })
  }
})

// POST /api/messages
router.post('/', async (req: Request, res: Response) => {
  const { docId, pdfTitle, recipientId, docType, module, fileds } = req.body
  if (!docId || !pdfTitle || !recipientId) {
    return res.status(400).json({ error: 'docId, pdfTitle, and recipientId are required' })
  }

  try {
    // Resolve human-readable title if the frontend still sent the raw UUID
    const resolvedTitle = looksLikeUuid(pdfTitle)
      ? await resolveTitle(docId, pdfTitle)
      : pdfTitle

    const rawToken = (await getPushToken(recipientId)) ?? ''
    const signerId = await addSignerToDocument({
      fileid: docId, title: resolvedTitle, signer: recipientId,
      role: 'approver', rawToken, docType, module, fileds,
    })

    if (rawToken) {
      fetch('https://exp.host/--/api/v2/push/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          to:    restoreExpoPrefix(rawToken.replace(/^ExponentPushToken/, '')),
          title: 'New document for signing',
          body:  resolvedTitle,
          data:  { docId, messageId: signerId, pdfTitle: resolvedTitle, docType, status: 'pending', signingMethod: 'mobile_direct' },
          sound: 'default',
        }),
      }).catch((err: Error) => console.error('[push notify]', err.message))
    }

    res.status(201).json({ id: signerId, docId, pdfTitle: resolvedTitle, docType, recipientId, status: 'pending' })
  } catch (error) {
    console.error('[messages POST] Error:', (error as Error).message)
    res.status(500).json({ error: (error as Error).message })
  }
})

// POST /api/messages/mark-signed — must be before /:id
router.post('/mark-signed', async (req: Request, res: Response) => {
  const { docId, recipientId } = req.body
  if (!docId || !recipientId) return res.status(400).json({ error: 'docId and recipientId are required' })

  try {
    await updateSignerStatusByDoc(docId, recipientId)
    res.json({ ok: true })
  } catch (error) {
    console.error('[messages mark-signed] Error:', (error as Error).message)
    res.status(500).json({ error: (error as Error).message })
  }
})

// PATCH /api/messages/:id
router.patch('/:id', async (req: Request, res: Response) => {
  const { id }     = req.params
  const { status } = req.body

  if (status !== 'signed') return res.status(400).json({ error: 'Only status "signed" is accepted' })

  try {
    await updateSignerStatusById(id)
    res.json({ ok: true })
  } catch (error) {
    console.error('[messages PATCH] Error:', (error as Error).message)
    res.status(500).json({ error: (error as Error).message })
  }
})

// DELETE /api/messages/:id
router.delete('/:id', async (req: Request, res: Response) => {
  const { id } = req.params
  try {
    await removeSignerEntry(id)
    res.json({ ok: true })
  } catch (error) {
    console.error('[messages DELETE] Error:', (error as Error).message)
    res.status(500).json({ error: (error as Error).message })
  }
})

export default router
