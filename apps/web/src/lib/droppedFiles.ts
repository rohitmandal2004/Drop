interface WebkitEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (file: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (
      success: (entries: WebkitEntryLike[]) => void,
      error?: (err: unknown) => void
    ) => void;
  };
}

async function readEntryFiles(entry: WebkitEntryLike): Promise<File[]> {
  if (entry.isFile && entry.file) {
    return new Promise<File[]>((resolve) => {
      entry.file!(
        (file) => resolve([file]),
        () => resolve([])
      );
    });
  }

  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    const allEntries: WebkitEntryLike[] = [];

    const readBatch = (): Promise<WebkitEntryLike[]> =>
      new Promise((resolve) => {
        reader.readEntries(
          (batch) => resolve(batch),
          () => resolve([])
        );
      });

    while (true) {
      const batch = await readBatch();
      if (batch.length === 0) break;
      allEntries.push(...batch);
    }

    const nested = await Promise.all(allEntries.map((child) => readEntryFiles(child)));
    return nested.flat();
  }

  return [];
}

/**
 * Recursively extracts all dropped files, including files inside dropped folders.
 */
export async function extractFilesFromDataTransfer(dt: DataTransfer | null): Promise<File[]> {
  if (!dt) return [];

  const items = dt.items ? Array.from(dt.items) : [];
  const entries = items
    .map((item) =>
      (item as unknown as { webkitGetAsEntry?: () => WebkitEntryLike | null }).webkitGetAsEntry?.() ??
      null
    )
    .filter((entry): entry is WebkitEntryLike => entry !== null);

  if (entries.length > 0 && entries.some((e) => e.isDirectory)) {
    const collected = await Promise.all(entries.map((entry) => readEntryFiles(entry)));
    const flat = collected.flat();
    if (flat.length > 0) return flat;
  }

  return Array.from(dt.files ?? []);
}
