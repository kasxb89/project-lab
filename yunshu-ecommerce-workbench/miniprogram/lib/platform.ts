export interface RequestResult { statusCode: number; data: unknown; }
export interface PlatformError { errMsg?: string; }
export interface Platform {
  request(options: {
    url: string; method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; data?: unknown; header: Record<string, string>; timeout: number;
    success(result: RequestResult): void; fail(error: PlatformError): void;
  }): unknown;
  login(options: { timeout: number; success(result: { code?: string }): void; fail(error: PlatformError): void }): unknown;
  getStorageSync(key: string): unknown;
  setStorageSync(key: string, value: unknown): void;
  removeStorageSync(key: string): void;
  uploadFile?(options: {
    url:string;filePath:string;name:string;formData:Record<string,string>;header:Record<string,string>;timeout:number;
    success(result:{statusCode:number;data:string}):void;fail(error:PlatformError):void;
  }): {onProgressUpdate?(callback:(event:{progress:number})=>void):void};
  downloadFile?(options:{url:string;header:Record<string,string>;timeout:number;success(result:{statusCode:number;tempFilePath:string}):void;fail(error:PlatformError):void}):unknown;
  saveImageToPhotosAlbum?(options:{filePath:string;success():void;fail(error:PlatformError):void}):unknown;
  saveVideoToPhotosAlbum?(options:{filePath:string;success():void;fail(error:PlatformError):void}):unknown;
  shareFileMessage?(options:{filePath:string;fileName?:string;success?():void;fail?():void}):void;
}

export interface AuthSession { token: string; ownerId: string; expiresAt: string; }
export interface AuthStatus {
  configured: boolean;
  authenticated: boolean;
  channels: string[];
  ownerId?: string;
  expiresAt?: string;
  wechat?: { configured: boolean };
}
export interface Profile {
  authenticated: boolean;
  ownerId?: string;
  nickname?: string;
  createdAt?: string;
  contacts: Record<string, { bound: boolean; masked?: string }>;
}
