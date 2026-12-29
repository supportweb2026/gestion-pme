/**
 * R2 en mémoire pour le serveur local et les tests : mêmes méthodes que le
 * sous-ensemble déclaré dans src/worker/d1.ts (head, get, put).
 */
import type { R2Bucket, R2ObjectBody } from "../src/worker/d1.ts";

export function createLocalR2(): R2Bucket {
  const objects = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  return {
    async head(key) {
      return objects.has(key) ? { key } : null;
    },
    async get(key): Promise<R2ObjectBody | null> {
      const o = objects.get(key);
      if (!o) return null;
      return {
        httpMetadata: { contentType: o.contentType },
        arrayBuffer: async () => o.bytes.slice().buffer as ArrayBuffer,
      };
    },
    async put(key, value, options) {
      const bytes = value instanceof Uint8Array ? value.slice() : new Uint8Array(value.slice(0));
      objects.set(key, { bytes, contentType: options?.httpMetadata?.contentType });
      return { key };
    },
  };
}
