export function initializeWorkspaceClient(ownerId:string):void;
export function workspaceStorageKey(key:string):string;
export function workspaceFetch(path:string,init?:RequestInit):Promise<Response>;
