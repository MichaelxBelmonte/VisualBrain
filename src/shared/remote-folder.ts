export interface RemoteFolder { host: string; root: string }
export interface RemoteEntry { name: string; directory: boolean; modified: number }
export interface RemoteFile {
  revision?: string;
  size?: number;
  text?: string;
  part?: 'head' | 'tail';
  binary?: boolean;
  missing?: boolean;
  secret?: boolean;
}
export interface RemoteSnapshot {
  entries: RemoteEntry[];
  truncated: boolean;
  file?: RemoteFile;
}

export function isLogPath(path: string): boolean {
  return /(?:^|\/)logs?\//i.test(path) || /\.(?:log|jsonl|ndjson)$/i.test(path);
}
