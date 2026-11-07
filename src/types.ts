export interface CliOptions {
  branch: string;
  fromCurrent: boolean;
  noSwitch: boolean;
}

export interface ResolvedPaths {
  mainWorktreePath: string;
  worktreePath: string;
  worktreeDirName: string;
}

export interface Config {
  palette: string[];
  postCreate: string[];
}

export type CreationMode =
  "existing" | "remote" | "current" | "base" | "default";
