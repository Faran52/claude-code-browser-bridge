import { sendToContent } from '../tabs';

const showOverlay = async (sessionId: string, tabId: number, visible: boolean): Promise<void> => {
  try {
    await sendToContent(sessionId, tabId, {
      args: {
        tabId,
        visible,
      },
      kind: 'command',
      tool: 'indicator',
    });
  }
  catch {
    // A page that cannot answer has no overlay to hide, and still photographs fine.
  }
};

export const withOverlayHidden = async <T>(
  sessionId: string,
  tabId: number,
  work: () => Promise<T>,
): Promise<T> => {
  await showOverlay(sessionId, tabId, false);

  try {
    return await work();
  }
  finally {
    await showOverlay(sessionId, tabId, true);
  }
};
