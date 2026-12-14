export function copyBrowserText(text: string, environment?: {
  navigator?: { clipboard?: Pick<Clipboard, 'writeText'> };
  document?: Document;
}): Promise<void>;
