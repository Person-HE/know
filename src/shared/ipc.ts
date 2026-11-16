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
  /** 等待主进程把 Python 后端拉起并就绪；就绪返回 true，失败/超时返回 false */
  whenBackendReady: 'kb:whenBackendReady',
  /** 在系统文件管理器中定位到指定文件/文件夹（文件会被选中） */
  showItemInFolder: 'kb:showItemInFolder',
  /** 用系统默认方式打开路径（文件夹=资源管理器，文件=关联程序） */
  openPath: 'kb:openPath',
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
  /** 当前应用版本号 */
  getAppVersion(): Promise<string>;
  /** 主进程存活探测 */
  ping(): Promise<boolean>;
  /**
   * 等待本地 Python 后端就绪。主进程在窗口创建后并行启动后端，
   * 渲染进程用它决定何时收起启动画面、开始发真实请求。
   * 非 Electron 环境（浏览器 dev）无此能力，调用方应自行兜底。
   */
  whenBackendReady(): Promise<boolean>;
}

/** 渲染进程全局 window 声明的扩展 */
declare global {
  interface Window {
    kbBridge?: KbBridgeApi;
  }
}
