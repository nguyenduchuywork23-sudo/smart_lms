export async function computeBlobSha256Hex(blob: Blob): Promise<string> {
  const buffer = await blob.arrayBuffer();
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function hexToBase64(hex: string): string {
  const clean = hex.trim().toLowerCase();
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < clean.length; i += 2) {
    bytes[i / 2] = parseInt(clean.slice(i, i + 2), 16);
  }
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(binary);
}

export interface MinioDirectUploadParams {
  uploadUrl: string;
  blob: Blob;
  mimeType: string;
  sha256Hex: string;
  onProgress?: (percent: number) => void;
}

export function extractPresignedHeaders(
  uploadUrl: string,
  mimeType: string,
  sha256Hex: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': mimeType,
  };

  try {
    const parsed = new URL(uploadUrl);
    const signedRaw =
      parsed.searchParams.get('X-Amz-SignedHeaders') ??
      parsed.searchParams.get('x-amz-signedheaders') ??
      '';
    const signedSet = new Set(
      signedRaw
        .split(';')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );

    if (signedSet.has('x-amz-checksum-sha256')) {
      headers['x-amz-checksum-sha256'] = hexToBase64(sha256Hex);
    }
    if (signedSet.has('x-amz-meta-sha256-hex')) {
      headers['x-amz-meta-sha256-hex'] = sha256Hex.toLowerCase();
    }
  } catch {
    // Fallback to Content-Type header only
  }

  return headers;
}

export function uploadToMinioPresignedUrl({
  uploadUrl,
  blob,
  mimeType,
  sha256Hex,
  onProgress,
}: MinioDirectUploadParams): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', uploadUrl, true);

    const headers = extractPresignedHeaders(uploadUrl, mimeType, sha256Hex);
    for (const [key, value] of Object.entries(headers)) {
      xhr.setRequestHeader(key, value);
    }

    if (xhr.upload && onProgress) {
      xhr.upload.onprogress = (event: ProgressEvent<EventTarget>) => {
        if (event.lengthComputable && event.total > 0) {
          const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
          onProgress(pct);
        }
      };
    }

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onProgress?.(100);
        resolve();
      } else {
        reject(
          new Error(
            `Direct MinIO S3 upload failed with HTTP ${xhr.status}: ${xhr.responseText.slice(0, 180)}`,
          ),
        );
      }
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading file directly to MinIO S3 storage'));
    };

    xhr.send(blob);
  });
}
