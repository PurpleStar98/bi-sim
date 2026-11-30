/** Versionsnummer der App (aus package.json, beim Build eingesetzt) */
declare const __APP_VERSION__: string;

// File System Access API (nur teilweise in den TypeScript-DOM-Typen enthalten)
interface FileSystemHandlePermissionDescriptor {
  mode?: 'read' | 'readwrite';
}
interface FileSystemFileHandle {
  queryPermission?(d?: FileSystemHandlePermissionDescriptor): Promise<PermissionState>;
  requestPermission?(d?: FileSystemHandlePermissionDescriptor): Promise<PermissionState>;
}
interface SaveFilePickerOptions {
  suggestedName?: string;
  types?: { description?: string; accept: Record<string, string[]> }[];
  id?: string;
}
interface Window {
  showSaveFilePicker?: (o?: SaveFilePickerOptions) => Promise<FileSystemFileHandle>;
  showOpenFilePicker?: (o?: SaveFilePickerOptions & { multiple?: boolean }) => Promise<FileSystemFileHandle[]>;
}
