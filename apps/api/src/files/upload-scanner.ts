/**
 * Hook for virus scanning of uploads (P3-20). Phase 3 has no external scanner: this default passes
 * every file. A real scanner can be plugged in before staging/production without changing callers.
 */
export interface UploadScanner {
  scan(content: Buffer, filename: string): Promise<{ clean: boolean; reason?: string }>;
}

export class NoScanUploadScanner implements UploadScanner {
  async scan(): Promise<{ clean: boolean }> {
    return { clean: true };
  }
}

export const UPLOAD_SCANNER = Symbol('UPLOAD_SCANNER');
