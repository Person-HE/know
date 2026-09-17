// src/server/common/types/win-dpapi.d.ts
// Windows DPAPI 原生模块类型声明（node-win-dpapi，可选依赖）。
// 仅在 Windows + 已安装该原生模块时可用；common 通过 try/require 懒加载，
// 缺失时 SecretStore.ensureMasterKey 抛 SYSF004，不会在 import 阶段崩溃。

/** DPAPI 封装接口，供 SecretStore 在编译期持有类型 */
export interface WinDpapi {
  protectData(
    data: Buffer,
    entropy?: Buffer | null,
    scope?: 'CurrentUser' | 'LocalMachine',
  ): Buffer;
  unprotectData(
    data: Buffer,
    entropy?: Buffer | null,
    scope?: 'CurrentUser' | 'LocalMachine',
  ): Buffer;
}

declare module 'node-win-dpapi' {
  const mod: WinDpapi;
  export = mod;
}

declare module 'win-dpapi' {
  const mod: WinDpapi;
  export = mod;
}
