import { useEffect, useState } from "react";
import { Camera } from "lucide-react";
import { getScreenshotImage } from "./services";
import type { Screenshot } from "./types";

const blobUrlCache = new Map<string, string>();
const inflightLoads = new Map<string, Promise<string>>();

export function invalidatePrivateImageCache(id?: string) {
  if (!id) {
    for (const url of blobUrlCache.values()) URL.revokeObjectURL(url);
    blobUrlCache.clear();
    return;
  }
  const existing = blobUrlCache.get(id);
  if (existing) {
    URL.revokeObjectURL(existing);
    blobUrlCache.delete(id);
  }
}

export async function loadPrivateImageUrl(screenshot: Screenshot): Promise<string> {
  const key = `${screenshot.id}:${screenshot.storagePath || ""}`;
  const cached = blobUrlCache.get(key);
  if (cached) return cached;

  const inflight = inflightLoads.get(key);
  if (inflight) return inflight;

  const promise = getScreenshotImage(screenshot)
    .then(blob => {
      const url = URL.createObjectURL(blob);
      blobUrlCache.set(key, url);
      return url;
    })
    .finally(() => {
      inflightLoads.delete(key);
    });

  inflightLoads.set(key, promise);
  return promise;
}

type PrivateImageProps = {
  screenshot: Screenshot;
  alt: string;
  fit?: "cover" | "contain";
  className?: string;
  eager?: boolean;
};

export default function PrivateImage({
  screenshot,
  alt,
  fit = "contain",
  className = "",
  eager = true,
}: PrivateImageProps) {
  const key = `${screenshot.id}:${screenshot.storagePath || ""}`;
  const [src, setSrc] = useState<string>(() => blobUrlCache.get(key) || "");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const cached = blobUrlCache.get(key);
    if (cached) {
      setSrc(cached);
      setFailed(false);
      return;
    }
    if (!eager || screenshot.storageBackend !== "supabase" || !screenshot.storagePath) return;

    let active = true;
    loadPrivateImageUrl(screenshot)
      .then(url => {
        if (!active) return;
        setSrc(url);
        setFailed(false);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [key, eager, screenshot]);

  if (failed || !src) {
    return (
      <div className="private-img-fallback" aria-label={alt}>
        <Camera size={20} />
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      className={className}
      style={{
        width: "100%",
        height: "100%",
        objectFit: fit,
        display: "block",
      }}
    />
  );
}
