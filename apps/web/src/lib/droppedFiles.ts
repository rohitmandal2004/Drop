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

const DROPPED_RELATIVE_PATHS = new WeakMap<File, string>();

/**
 * Returns a file's relative folder path (e.g. "Photos/2026/beach.jpg") if it came from
 * either a dropped folder or a `<input webkitdirectory>` folder picker.
 */
export function getFileRelativePath(file: File): string | undefined {
  const fromDrop = DROPPED_RELATIVE_PATHS.get(file);
  if (fromDrop && fromDrop.includes("/")) {
    return fromDrop;
  }
  const fromPicker = (file as File & { webkitRelativePath?: string }).webkitRelativePath;
  if (fromPicker && fromPicker.includes("/")) {
    return fromPicker;
  }
  return undefined;
}

async function readEntryFiles(entry: WebkitEntryLike, parentPath = ""): Promise<File[]> {
  const currentPath = parentPath ? `${parentPath}/${entry.name}` : entry.name;

  if (entry.isFile && entry.file) {
    return new Promise<File[]>((resolve) => {
      entry.file!(
        (file) => {
          if (currentPath.includes("/")) {
            DROPPED_RELATIVE_PATHS.set(file, currentPath);
          }
          resolve([file]);
        },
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

    const nested = await Promise.all(
      allEntries.map((child) => readEntryFiles(child, currentPath))
    );
    return nested.flat();
  }

  return [];
}

/**
 * Recursively extracts all dropped files, including files inside dropped folders,
 * preserving each file's relative folder path for subfolder reconstruction.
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
