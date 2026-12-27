const ID = 'content';

// Registered here because listing it in the manifest makes Firefox grant every one of its sites at install.
export const registerContentScript = async (): Promise<void> => {
  const registered = await browser.scripting.getRegisteredContentScripts({ ids: [ID] });

  if (registered.length > 0) {
    return;
  }

  await browser.scripting.registerContentScripts([{
    allFrames: true,
    id: ID,
    js: ['content.js'],
    matches: ['<all_urls>'],
    runAt: 'document_idle',
  }]);
};
