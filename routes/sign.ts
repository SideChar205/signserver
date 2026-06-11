import { Request, Response, Router } from "express";
import fs from "fs";
import forge from "node-forge";
import os from "os";
import path from "path";
import { recordSigningDetails } from "../lib/documentStore";
import { embedClientSignature, embedSignature, SIGNATURE_SLOTS } from "../lib/pdfSigner";
import { pendingPolls } from "../lib/pendingPolls";
import { getAccessKey, getFiledb, getFileserverUrl, getModule } from "../lib/platformConfig";
import { publishSigningComplete } from "../lib/redisPublisher";
import { getSession, updateSession } from "../lib/sessions";

const PDFS_DIR = path.join(os.tmpdir(), 'dsign-temp');
const PLATFORM_SERVER_URI = process.env.PLATFORM_SERVER_URI || "";
const PLATFORM_ACCESS_KEY = process.env.PLATFORM_ACCESS_KEY || "";

async function updateSignedRecordInDb(docId: string, signers: any[]): Promise<void> {
  if (!PLATFORM_SERVER_URI) {
    console.warn("[sign] PLATFORM_SERVER_URI not set — skipping DB update");
    return;
  }

  try {
    const action = `${getModule()}/mongo/update`;
    const resolveUrl = `${PLATFORM_SERVER_URI}/server/apis/${action}`;
    console.log(`[sign] resolving update endpoint: ${resolveUrl}`);

    const resolveRes = await fetch(resolveUrl, {
      headers: { "x-access-key": PLATFORM_ACCESS_KEY },
    });
    console.log(`[sign] resolve status: ${resolveRes.status}`);
    if (!resolveRes.ok) throw new Error(`Failed to resolve update endpoint (${resolveRes.status})`);

    const { url, method } = (await resolveRes.json()) as { url: string; method?: string };
    console.log(`[sign] update endpoint resolved: ${method ?? "POST"} ${url}`);

    const res = await fetch(url, {
      method: (method ?? "POST").toUpperCase(),
      headers: { "Content-Type": "application/json", "x-access-key": PLATFORM_ACCESS_KEY },
      body: JSON.stringify({
        schemaname: getFiledb(),
        filter: { _id: docId },
        data: { status: "signed", signers },
      }),
    });
    console.log(`[sign] DB update response: ${res.status}`);
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Update failed (${res.status}): ${text}`);
    }
  } catch (err) {
    console.error("[sign] updateSignedRecordInDb failed:", (err as Error).message);
  }
}

async function notifyUploadServer(docId: string): Promise<void> {
  const sigDataPath = path.join(PDFS_DIR, `${docId}.sig.json`);
  const signedPdfPath = path.join(PDFS_DIR, `${docId}.pdf`);

  console.log("[notifyUploadServer] PDFS_DIR:", PDFS_DIR);
  console.log("[notifyUploadServer] sigDataPath:", sigDataPath, "exists:", fs.existsSync(sigDataPath));
  console.log("[notifyUploadServer] signedPdfPath:", signedPdfPath, "exists:", fs.existsSync(signedPdfPath));

  if (!fs.existsSync(sigDataPath) || !fs.existsSync(signedPdfPath)) {
    console.warn("[notifyUploadServer] missing files — skipping upload");
    return;
  }

  const base = await getFileserverUrl();
  const mod = getModule();
  const fld = getFiledb();
  const key = getAccessKey();

  let originalName = `${docId}.pdf`;
  try {
    const metaRes = await fetch(`${base}/dir/${mod}/${fld}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-access-key": key },
      body: JSON.stringify({ filter: { _id: docId }, paging: { limit: 1 } }),
    });
    if (metaRes.ok) {
      const meta = (await metaRes.json()) as any;
      originalName = meta?.files?.[0]?.originalName ?? originalName;
      console.log("[notifyUploadServer] resolved originalName:", originalName);
    }
  } catch {
    /* keep fallback */
  }

  const formData = new FormData();
  const blob = new Blob([fs.readFileSync(signedPdfPath)], { type: "application/pdf" });
  formData.append("file", blob, originalName);

  const patchUrl = `${base}/file/${mod}/${fld}/${docId}`;
  console.log("[notifyUploadServer] PATCHing to:", patchUrl);

  const patchRes = await fetch(patchUrl, {
    method: "PATCH",
    headers: { "x-access-key": key },
    body: formData,
  });
  console.log("[notifyUploadServer] PATCH status:", patchRes.status);

  const raw = JSON.parse(fs.readFileSync(sigDataPath, "utf8"));
  const sigDataArray = Array.isArray(raw) ? raw : [raw];

  const signers = sigDataArray.map((s: any) => ({
    signer:         s.fullName,
    role:           SIGNATURE_SLOTS[s.slotIndex]?.label ?? `Slot ${s.slotIndex}`,
    date:           s.timestamp.slice(0, 10),
    position:       s.position,
    docHash:        s.docHash,
    signatureImage: s.signatureImage ?? null,
  }));

  const signersPatchRes = await fetch(patchUrl, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", "x-access-key": key },
    body: JSON.stringify({ signers, status: "signed" }),
  });
  console.log("[notifyUploadServer] signers PATCH status:", signersPatchRes.status);

  // Upload sig.json — strip .pdf extension from docId to avoid sanitization issues
  const sigBaseName = docId.replace(/\.[^.]+$/, '');
  const sigFileName = `${sigBaseName}.sig.json`;
  const sigFormData = new FormData();
  const sigBlob = new Blob([fs.readFileSync(sigDataPath)], { type: "application/json" });
  sigFormData.append("file", sigBlob, sigFileName);
  const sigUploadRes = await fetch(`${base}/upload/${mod}/${fld}?name=${sigBaseName}.sig`, {
    method: "POST",
    headers: { "x-access-key": key },
    body: sigFormData,
  });
  console.log("[notifyUploadServer] sig.json upload status:", sigUploadRes.status);
  if (sigUploadRes.ok) {
    const uploaded = await sigUploadRes.json() as any;
    console.log("[notifyUploadServer] sig.json uploaded id:", uploaded?._id);
  }

  // Clean up both local temp files — fileserver is now the source of truth
  try { fs.unlinkSync(signedPdfPath); } catch {}
  try { fs.unlinkSync(sigDataPath);   } catch {}
}

const router = Router();

router.post("/", async (req: Request, res: Response) => {
  const { token, signature, certificate, fullName, position, signatureImage } = req.body;

  if (!token || !signature || !certificate) {
    return res.status(400).json({ error: "token, signature, and certificate are all required" });
  }

  const session = getSession(token);
  if (!session) return res.status(404).json({ error: "Session not found or has expired" });
  if (session.status === "signed") return res.status(409).json({ error: "Document has already been signed" });

  try {
    if (session.prePreparedPdf && session.cmsDer && session.pendingSlotDataJson) {
      const pdf = session.prePreparedPdf;
      const byteRangeMatch = pdf.toString("latin1").match(/\/ByteRange \[(\d+) (\d+) (\d+) (\d+)\]/);
      if (!byteRangeMatch) throw new Error("ByteRange not found in pre-prepared PDF");
      const byteRange = [1, 2, 3, 4].map((i) => parseInt(byteRangeMatch[i]));
      await embedClientSignature(
        session.docId,
        signature,
        session.certPem ?? certificate,
        session.prePreparedPdf,
        byteRange,
        session.pendingSlotDataJson,
        session.cmsDer,
        session.signedAttrsDer,
      );
    } else {
      await embedSignature(
        session.docId,
        session.slotIndex,
        signature,
        certificate,
        fullName,
        position,
        signatureImage,
      );
    }

    updateSession(token, { status: "signed", signature, certificate });

    const timestamp = new Date().toISOString();
    const slotLabel = SIGNATURE_SLOTS[session.slotIndex]?.label ?? `Slot ${session.slotIndex}`;
    let signerCN = fullName?.trim() || "Unknown";
    try {
      const cert = forge.pki.certificateFromPem(certificate);
      signerCN = cert.subject.getField("CN")?.value ?? signerCN;
    } catch {
      /* fall back */
    }

    recordSigningDetails(session.docId, signerCN, {
      fullName: signerCN,
      position: session.position?.trim() || position?.trim() || "",
      slotLabel,
      docHash: session.docHash,
      timestamp,
    }).catch((err: Error) => console.error("[sign] recordSigningDetails failed:", err.message));

    const sigDataPath = path.join(PDFS_DIR, "signed", `${session.docId}.sig.json`);
    const signers = fs.existsSync(sigDataPath)
      ? (() => {
          const raw = JSON.parse(fs.readFileSync(sigDataPath, "utf8"));
          const arr = Array.isArray(raw) ? raw : [raw];
          return arr.map((s: any) => ({
            signer:         s.fullName,
            role:           SIGNATURE_SLOTS[s.slotIndex]?.label ?? `Slot ${s.slotIndex}`,
            date:           s.timestamp.slice(0, 10),
            position:       s.position,
            docHash:        s.docHash,
            signatureImage: s.signatureImage ?? null,
          }));
        })()
      : [{ signer: signerCN, role: slotLabel, date: timestamp.slice(0, 10), position, docHash: session.docHash }];

    // Wait for both file upload AND DB status update before notifying platform-web.
    // This ensures mongo/read returns status="signed" when the page re-fetches.
    Promise.all([
      notifyUploadServer(session.docId),
      updateSignedRecordInDb(session.docId, signers),
    ])
      .then(() => publishSigningComplete(session.docId))
      .catch((err: Error) => console.error("[sign] upload/notify failed:", err.message));

    if (pendingPolls.has(token)) {
      const resolve = pendingPolls.get(token)!;
      pendingPolls.delete(token);
      resolve({ status: "signed", docId: session.docId });
    }

    res.json({ status: "ok", docId: session.docId });
  } catch (error) {
    console.error("[sign] Error:", (error as Error).message);
    res.status(500).json({ error: (error as Error).message });
  }
});

export default router;
