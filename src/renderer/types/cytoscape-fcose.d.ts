/**
 * cytoscape-fcose 未发布官方类型声明。
 * 声明为 any 后，cytoscape 的 layout/animate 选项里 fcose 特有的
 * `fit`、`elements` 等字段也能通过类型检查（这些字段运行时确实存在）。
 */
declare module 'cytoscape-fcose';
