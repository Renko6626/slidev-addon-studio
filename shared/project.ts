export interface ProjectFile {
  name: string
  /** Relative to the project root, with forward slashes on every platform. */
  path: string
  kind: 'file' | 'directory' | 'link'
  children?: ProjectFile[]
}

export type GuideFileStatus = 'missing' | 'outdated' | 'current' | 'custom'

export interface ProjectGuidesStatus {
  agents: GuideFileStatus
  claude: GuideFileStatus
}

export interface ProjectInfo {
  name: string
  /** A directory on the machine running the current Slidev service. */
  root: string
  entry: string
  agentsGuide?: string
  claudeGuide?: string
  studioSkill?: string
  guidesStatus?: ProjectGuidesStatus
  files: ProjectFile[]
}

export interface SyncProjectGuidesResult {
  project: ProjectInfo
  written: ('AGENTS.md' | 'CLAUDE.md')[]
  skipped: ('AGENTS.md' | 'CLAUDE.md')[]
}
