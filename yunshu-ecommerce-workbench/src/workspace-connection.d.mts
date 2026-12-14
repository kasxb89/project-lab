export function verifiedWorkspaceOwner(status: { workspaceOwnerId?: unknown; ownerId?: unknown; required?: unknown } | null | undefined): string | undefined;
export function needsWorkspaceConnection(status: { workspaceOwnerId?: unknown; ownerId?: unknown; required?: unknown } | null | undefined): boolean;
export function connectWorkspace(token: string, fetchImpl?: typeof fetch): Promise<{ ownerId?: string; workspaceOwnerId?: string }>;
