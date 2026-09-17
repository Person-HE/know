export interface ApiResponse<T> {
  code: string;
  data: T | null;
  message: string;
  requestId: string;
}

export interface Paginated<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface PaginationParams {
  page?: number;
  pageSize?: number;
}

export type ErrorCode =
  | 'SYSP001' | 'SYSP002' | 'SYSP003' | 'SYSP004' | 'SYSP005'
  | 'SYSA001' | 'SYSA002' | 'SYSA003' | 'SYSA004'
  | 'SYSB001' | 'SYSB002' | 'SYSB003' | 'SYSB404' | 'SYSB405' | 'SYSB406'
  | 'SYSF001' | 'SYSF002' | 'SYSF003' | 'SYSF004' | 'SYSF005' | 'SYSF006' | 'SYSF007' | 'SYSF008' | 'SYSF009' | 'SYSF010'
  | 'KBP001'
  | 'KBA001' | 'KBA002'
  | 'KBB001' | 'KBB002' | 'KBB003' | 'KBB006' | 'KBB007' | 'KBB008' | 'KBB009' | 'KBB404' | 'KBB405' | 'KBB409'
  | 'KBF001' | 'KBF002' | 'KBF003'
  | 'TSP001' | 'TSP002' | 'TSP003' | 'TSP004' | 'TSP005' | 'TSP006'
  | 'TSA001'
  | 'TSB003' | 'TSB004' | 'TSB005' | 'TSB006' | 'TSB007' | 'TSB008' | 'TSB009' | 'TSB010' | 'TSB011' | 'TSB013' | 'TSB404'
  | 'TSF001' | 'TSF002' | 'TSF003' | 'TSF004' | 'TSF005'
  | 'AIP001' | 'AIP002' | 'AIP003' | 'AIP004'
  | 'AIA001' | 'AIA002'
  | 'AIB001' | 'AIB002' | 'AIB003' | 'AIB004' | 'AIB005' | 'AIB006' | 'AIB007' | 'AIB008' | 'AIB009' | 'AIB010' | 'AIB404' | 'AIB405' | 'AIB409'
  | 'AIF001' | 'AIF002' | 'AIF003' | 'AIF004' | 'AIF005' | 'AIF006' | 'AIF007'
  | 'GRP001' | 'GRP002' | 'GRP003' | 'GRP004' | 'GRP005'
  | 'GRA001'
  | 'GRB002' | 'GRB003' | 'GRB004' | 'GRB005' | 'GRB006' | 'GRB404' | 'GRB405' | 'GRB409'
  | 'GRF001' | 'GRF002' | 'GRF003' | 'GRF004'
  | 'DPP001' | 'DPP002' | 'DPP003'
  | 'DPA001' | 'DPA002'
  | 'DPB001' | 'DPB002' | 'DPB003' | 'DPB004' | 'DPB005' | 'DPB006' | 'DPB404' | 'DPB405' | 'DPB406' | 'DPB409' | 'DPB410' | 'DPB411'
  | 'DPF001' | 'DPF002' | 'DPF003' | 'DPF004';

export interface ApiError {
  code: ErrorCode;
  message: string;
  requestId: string;
}
