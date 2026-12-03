/**
 * Cloudflare Worker + SQLite Durable Object FIFO Queue
 * Mengatur antrean eksekusi Create Sales Order & Refund secara berurutan (1 job per waktu)
 * antara Google Sheets (Apps Script) dan Python Worker Daemon di Server Ubuntu (AWS).
 */

const DEFAULT_TOKEN_SHA256 = "c2f8fb142a414c7e1abd2f4aa8fa0f5ade612bb6661bd1406b09b33059bf307f";
const JOB_TTL_MS = 2 * 60 * 60 * 1000;      // Simpan riwayat job selama 2 jam
const STALE_JOB_TIMEOUT_MS = 3 * 60 * 1000; // Fail-safe jika worker server putus > 3 menit tanpa heartbeat

async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text || ""));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function isAuthorized(request, env) {
  const url = new URL(request.url);
  const provided = (
    request.headers.get("X-Bridge-Token") ||
    url.searchParams.get("token") ||
    ""
  ).trim();

  if (!provided) return false;
  if (env.BRIDGE_TOKEN) {
    return provided === String(env.BRIDGE_TOKEN).trim();
  }
  const hash = await sha256Hex(provided);
  return hash === DEFAULT_TOKEN_SHA256;
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Public health check tanpa kredensial
    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/health")) {
      const id = env.ORDER_QUEUE.idFromName("global-klik-queue");
      const stub = env.ORDER_QUEUE.get(id);
      return stub.fetch(new Request("https://do/health", { method: "GET" }));
    }

    // Seluruh endpoint lainnya wajib menyertakan X-Bridge-Token yang valid
    const ok = await isAuthorized(request, env);
    if (!ok) {
      return jsonResponse({ status: "error", message: "Unauthorized: X-Bridge-Token tidak valid." }, 401);
    }

    const id = env.ORDER_QUEUE.idFromName("global-klik-queue");
    const stub = env.ORDER_QUEUE.get(id);
    return stub.fetch(request);
  },
};

export class OrderQueueDO {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async _getMeta() {
    const meta = await this.ctx.storage.get("meta");
    return meta || {
      pendingIds: [],
      activeJobId: null,
      recentIds: [],
      lastWorkerHeartbeat: 0,
    };
  }

  async _saveMeta(meta) {
    await this.ctx.storage.put("meta", meta);
  }

  async _recoverStaleActiveJob(meta, now) {
    if (!meta.activeJobId) return;
    const activeJob = await this.ctx.storage.get(`job:${meta.activeJobId}`);
    if (!activeJob) {
      meta.activeJobId = null;
      await this._saveMeta(meta);
      return;
    }
    const lastBeat = activeJob.heartbeatAt || activeJob.startedAt || activeJob.createdAt || 0;
    if (now - lastBeat > STALE_JOB_TIMEOUT_MS) {
      activeJob.state = "failed";
      activeJob.finishedAt = now;
      activeJob.inputPayload = null;
      activeJob.result = {
        ok: false,
        error: "Worker di server Ubuntu tidak merespons selama >3 menit (pastikan service klik-order-worker berjalan).",
        lastStatus: "ERROR: Worker Timeout",
        logs: [],
      };
      await this.ctx.storage.put(`job:${activeJob.jobId}`, activeJob);
      meta.activeJobId = null;
      await this._saveMeta(meta);
    }
  }

  async _pruneOldJobs(meta, now) {
    const kept = [];
    for (const jid of meta.recentIds || []) {
      const job = await this.ctx.storage.get(`job:${jid}`);
      if (!job) continue;
      if (now - (job.createdAt || 0) > JOB_TTL_MS && jid !== meta.activeJobId && !meta.pendingIds.includes(jid)) {
        await this.ctx.storage.delete(`job:${jid}`);
      } else {
        kept.push(jid);
      }
    }
    meta.recentIds = kept;
  }

  _capLogsSize(resultObj) {
    if (!resultObj || !Array.isArray(resultObj.logs)) return resultObj;
    // Baris ERROR (row[8] !== 'OK') menyimpan full curl & full response tanpa dipotong pendek
    // (batas sel Google Sheets = 50.000 char), sedangkan baris OK diringkas agar muat < 128 KB Durable Object.
    const cappedLogs = resultObj.logs.map((row) => {
      if (!Array.isArray(row)) return row;
      const isErrRow = String(row[8] || "").toUpperCase() !== "OK";
      const limit = isErrRow ? 45000 : 1200;
      return row.map((cell, idx) => {
        const s = cell === null || cell === undefined ? "" : String(cell);
        return idx >= 9 && s.length > limit ? s.slice(0, limit) + "...(truncated)" : s;
      });
    });

    // Jaga total payload key Durable Object tetap aman < 115 KB dengan memangkas baris OK lebih dulu bila perlu
    let serialized = JSON.stringify(cappedLogs);
    if (serialized.length > 115000) {
      for (let i = 0; i < cappedLogs.length && serialized.length > 115000; i++) {
        const r = cappedLogs[i];
        if (Array.isArray(r) && String(r[8] || "").toUpperCase() === "OK") {
          if (r[9] && String(r[9]).length > 250) r[9] = String(r[9]).slice(0, 250) + "...(trimmed)";
          if (r[10] && String(r[10]).length > 250) r[10] = String(r[10]).slice(0, 250) + "...(trimmed)";
          serialized = JSON.stringify(cappedLogs);
        }
      }
    }
    return Object.assign({}, resultObj, { logs: cappedLogs });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();
    const now = Date.now();

    try {
      const meta = await this._getMeta();
      await this._recoverStaleActiveJob(meta, now);

      // 1. GET /health
      if (method === "GET" && (path === "/" || path === "/health")) {
        const workerOnline = meta.lastWorkerHeartbeat > 0 && now - meta.lastWorkerHeartbeat < 30000;
        return jsonResponse({
          status: "ok",
          service: "klik-order-fifo-queue",
          workerOnline,
          lastWorkerHeartbeatAgoMs: meta.lastWorkerHeartbeat ? now - meta.lastWorkerHeartbeat : null,
          activeJobId: meta.activeJobId,
          queuedCount: meta.pendingIds.length,
        });
      }

      // 2. POST /jobs -> Google Sheets menambahkan job baru ke antrean FIFO
      if (method === "POST" && path === "/jobs") {
        const body = await request.json();
        await this._pruneOldJobs(meta, now);

        const jobId = `job_${now}_${Math.random().toString(36).slice(2, 8)}`;
        const aheadCount = (meta.activeJobId ? 1 : 0) + meta.pendingIds.length;
        const queuePosition = aheadCount + 1;

        const jobRecord = {
          jobId,
          state: "queued",
          withRefund: Boolean(body.withRefund),
          requestedBy: String(body.requestedBy || ""),
          sheetName: String((body.inputPayload && body.inputPayload.inputSheetName) || "Input"),
          currentStep: aheadCount > 0 ? `Menunggu antrean (${aheadCount} proses di depan)` : "Menunggu diambil server...",
          hitCount: 0,
          salesOrderNo: "",
          inputPayload: body.inputPayload || {},
          result: null,
          createdAt: now,
          startedAt: 0,
          heartbeatAt: now,
          finishedAt: 0,
        };

        meta.pendingIds.push(jobId);
        meta.recentIds.push(jobId);
        await this.ctx.storage.put(`job:${jobId}`, jobRecord);
        await this._saveMeta(meta);

        return jsonResponse({
          status: "ok",
          jobId,
          queuePosition,
          aheadCount,
          workerOnline: meta.lastWorkerHeartbeat > 0 && now - meta.lastWorkerHeartbeat < 30000,
        });
      }

      // 3. GET /jobs/:jobId -> Google Sheets memantau posisi antrean & step real-time
      if (method === "GET" && path.startsWith("/jobs/")) {
        const jobId = decodeURIComponent(path.slice("/jobs/".length));
        const job = await this.ctx.storage.get(`job:${jobId}`);
        if (!job) {
          return jsonResponse({ status: "error", message: `Job '${jobId}' tidak ditemukan.` }, 404);
        }

        let queuePosition = 0;
        if (job.state === "queued") {
          const idx = meta.pendingIds.indexOf(jobId);
          queuePosition = (meta.activeJobId ? 1 : 0) + (idx >= 0 ? idx + 1 : 1);
        } else if (job.state === "running") {
          queuePosition = 1;
        }

        return jsonResponse({
          status: "ok",
          workerOnline: meta.lastWorkerHeartbeat > 0 && now - meta.lastWorkerHeartbeat < 30000,
          job: {
            jobId: job.jobId,
            state: job.state,
            queuePosition,
            sheetName: job.sheetName,
            currentStep: job.currentStep,
            hitCount: job.hitCount,
            salesOrderNo: job.salesOrderNo,
            result: job.result,
            createdAt: job.createdAt,
            startedAt: job.startedAt,
            finishedAt: job.finishedAt,
          },
        });
      }

      // 4. POST /worker/claim -> Daemon di Server Ubuntu menarik 1 job secara berurutan (strict FIFO)
      if (method === "POST" && path === "/worker/claim") {
        meta.lastWorkerHeartbeat = now;

        // Jika masih ada job yang sedang running, tahan antrean berikutnya sampai selesai!
        if (meta.activeJobId) {
          await this._saveMeta(meta);
          return jsonResponse({ status: "ok", job: null, reason: "busy_active_job" });
        }

        while (meta.pendingIds.length > 0) {
          const nextId = meta.pendingIds.shift();
          const nextJob = await this.ctx.storage.get(`job:${nextId}`);
          if (!nextJob || nextJob.state !== "queued") continue;

          nextJob.state = "running";
          nextJob.startedAt = now;
          nextJob.heartbeatAt = now;
          nextJob.currentStep = "Memulai eksekusi di server...";
          meta.activeJobId = nextId;

          await this.ctx.storage.put(`job:${nextId}`, nextJob);
          await this._saveMeta(meta);

          return jsonResponse({
            status: "ok",
            job: {
              jobId: nextJob.jobId,
              withRefund: nextJob.withRefund,
              requestedBy: nextJob.requestedBy,
              inputPayload: nextJob.inputPayload,
            },
          });
        }

        await this._saveMeta(meta);
        return jsonResponse({ status: "ok", job: null });
      }

      // 5. POST /worker/progress -> Daemon melaporkan step yang sedang di-hit secara live
      if (method === "POST" && path === "/worker/progress") {
        const body = await request.json();
        meta.lastWorkerHeartbeat = now;
        await this._saveMeta(meta);

        const job = await this.ctx.storage.get(`job:${body.jobId}`);
        if (job && job.state === "running") {
          job.heartbeatAt = now;
          if (body.currentStep) job.currentStep = String(body.currentStep);
          if (body.hitCount !== undefined) job.hitCount = Number(body.hitCount);
          if (body.salesOrderNo) job.salesOrderNo = String(body.salesOrderNo);
          await this.ctx.storage.put(`job:${job.jobId}`, job);
        }
        return jsonResponse({ status: "ok" });
      }

      // 6. POST /worker/complete -> Daemon menyelesaikan job & membuka kunci antrean berikutnya
      if (method === "POST" && path === "/worker/complete") {
        const body = await request.json();
        meta.lastWorkerHeartbeat = now;

        const job = await this.ctx.storage.get(`job:${body.jobId}`);
        if (job) {
          job.state = body.ok ? "completed" : "failed";
          job.finishedAt = now;
          job.heartbeatAt = now;
          job.currentStep = body.ok ? "Selesai" : "Gagal";
          job.inputPayload = null; // Hapus kredensial login user segera setelah selesai
          job.result = this._capLogsSize(body.result || {});
          await this.ctx.storage.put(`job:${job.jobId}`, job);
        }

        if (meta.activeJobId === body.jobId) {
          meta.activeJobId = null;
        }
        await this._saveMeta(meta);
        return jsonResponse({ status: "ok" });
      }

      return jsonResponse({ status: "error", message: `Endpoint tidak ditemukan: ${method} ${path}` }, 404);
    } catch (err) {
      return jsonResponse({ status: "error", message: err && err.message ? err.message : String(err) }, 500);
    }
  }
}
