/**
 * tree.js — builds a tree's 4,096 leaves on worker threads (about 4.1 million hashes: half a minute
 * on one core, a few seconds spread over the Mac's cores), so the daemon never stalls.
 * The seed goes to the workers through memory only (workerData), never to disk or a log.
 */
import { Worker, isMainThread, workerData, parentPort } from "node:worker_threads";
import { availableParallelism } from "node:os";
import { wotsLeaf, LEAVES } from "./wots.js";

if (!isMainThread && workerData?.leafTreeJob) {
  const { seed, pubSeed, kind, epoch, from, to } = workerData;
  const out = new Uint8Array((to - from) * 32);
  for (let i = from; i < to; i++) out.set(wotsLeaf(seed, pubSeed, kind, epoch, i), (i - from) * 32);
  seed.fill(0);
  parentPort.postMessage(out, [out.buffer]);
}

/** → Promise<Uint8Array[4096]> (each 32 bytes). `threads` defaults to the cores less one, at most 8. */
export async function buildLeaves({ seed, pubSeed, kind, epoch, threads, onProgress }) {
  const n = Math.max(1, Math.min(8, threads || availableParallelism() - 1));
  const per = Math.ceil(LEAVES / n);
  let done = 0;
  const parts = await Promise.all(Array.from({ length: n }, (_, k) => {
    const from = k * per, to = Math.min(LEAVES, from + per);
    return new Promise((resolve, reject) => {
      const w = new Worker(new URL(import.meta.url), { workerData: { leafTreeJob: true, seed: seed.slice(), pubSeed, kind, epoch, from, to } });
      w.once("message", (buf) => { done += to - from; onProgress?.(done / LEAVES); resolve({ from, buf }); w.terminate(); });
      w.once("error", reject);
      w.once("exit", (code) => { if (code !== 0 && code !== 1) reject(new Error("tree worker stopped (" + code + ")")); });
    });
  }));
  const leaves = new Array(LEAVES);
  for (const { from, buf } of parts) for (let i = 0; i * 32 < buf.length; i++) leaves[from + i] = buf.slice(i * 32, i * 32 + 32);
  return leaves;
}
