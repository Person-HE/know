// ffprobe-static 无类型声明：仅导出 ffprobe 可执行文件路径（最低声明，够用即可）
declare module 'ffprobe-static' {
  export const ffprobePath: string;
  export const path: string;
}