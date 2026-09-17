/**
 * Electron 主进程 ↔ preload ↔ renderer 共享的 IPC 契约与 kbBridge 类型。
 * 该文件被 main / preload / renderer 三端 import（仅类型，无运行时依赖）。
 */

/** IPC 通道名常量 */
export const KB_IPC = {
  openPathDialog: 'kb:openPathDialog',
  openLogFolder: 'kb:openLogFolder',
  getAppVersion: 'kb:getAppVersion',
  platform: 'kb:platform',
  ping: 'kb:ping',
  /** 在系统文件管理器中定位到指定文件/文件夹（文件会被选中） */
  showItemInFolder: 'kb:showItemInFolder',
  /** 用系统默认方式打开路径（文件夹=资源管理器，文件=关联程序） */
  openPath: 'kb:openPath',
  /** 以知识库相对路径在资源管理器中定位（主进程解析 %DATA%/<库名>/<relPath>） */
  revealKbPath: 'kb:revealKbPath',
  /** 用系统默认程序打开知识库相对路径对应的文件/目录 */
  openKbPath: 'kb:openKbPath',
  /** 把外部目录拷贝进知识库并返回相对路径（导入前置于后端 scan） */
  importExternalFolder: 'kb:importExternalFolder',
} as const;

export type KbIpcChannel = (typeof KB_IPC)[keyof typeof KB_IPC];

/** 通过 preload contextBridge 暴露到 window.kbBridge 的对外接口 */
export interface KbBridgeApi {
  /** 后端 REST API 的绝对基址（生产 Electron 下为 http://127.0.0.1:<port>/api/v1） */
  readonly apiBaseUrl: string;
  /** 后端 LocalToken 引导基址 */
  readonly bootstrapUrl: string;
  /** 平台标识（win32/darwin/linux） */
  readonly platform: string;
  /** 打开系统目录选择框，返回所选目录或 null（取消） */
  openPathDialog(): Promise<string | null>;
  /** 打开日志目录（系统文件管理器） */
  openLogFolder(): Promise<void>;
  /**
   * 在系统文件管理器中定位到指定路径并选中（Windows=资源管理器，macOS=Finder）。
   * 传文件路径时会选中该文件；传目录路径时进入该目录。
   * @param absPath 绝对路径
   * @returns 失败时的错误描述，成功返回 null
   */
  showItemInFolder(absPath: string): Promise<string | null>;
  /** 用系统默认方式打开路径（目录=资源管理器，文件=关联程序） */
  openPath(absPath: string): Promise<string | null>;
  /**
   * 以知识库相对路径在系统文件管理器中定位（Windows=资源管理器并选中）。
   * @param kbName 知识库名（= %DATA% 下的目录名）
   * @param relPath 相对路径（'/' 分隔；'' 或 '/' 表示库根目录）
   * @returns 失败时的错误描述，成功返回 null
   */
  revealKbPath(kbName: string, relPath: string): Promise<string | null>;
  /** 用系统默认程序打开知识库相对路径对应的文件/目录 */
  openKbPath(kbName: string, relPath: string): Promise<string | null>;
  /**
   * 把磁盘上的外部目录拷贝为 %DATA%/<kbName>/<name>，返回其相对路径。
   * 目标已存在同名目录时返回 null（调用方提示无需重复导入）。
   * @param kbName 知识库名
   * @param sourceAbsPath 磁盘绝对路径（目录）
   */
  importExternalFolder(kbName: string, sourceAbsPath: string): Promise<string | null>;
  /** 当前应用版本号 */
  getAppVersion(): Promise<string>;
  /** 主进程存活探测 */
  ping(): Promise<boolean>;
}

/** 渲染进程全局 window 声明的扩展 */
declare global {
  interface Window {
    kbBridge?: KbBridgeApi;
  }
}
