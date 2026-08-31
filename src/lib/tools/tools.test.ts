import {
  describe,
  expect,
  it,
} from 'vitest';

import {
  isToolName,
  isWireName,
  parseTool,
  TOOL_DESCRIPTIONS,
  TOOL_NAMES,
  TOOL_SCHEMAS,
  WIRE_SCHEMAS,
} from './tools';

describe('the catalogue', () => {
  it('describes every tool it lists', () => {
    for (const name of TOOL_NAMES) {
      expect(TOOL_DESCRIPTIONS[name], name).toBeTruthy();
    }
  });

  it('exposes Chrome\'s names, so a model\'s habits transfer', () => {
    for (const name of [
      'computer',
      'read_page',
      'get_page_text',
      'find',
      'navigate',
      'form_input',
      'read_console_messages',
      'read_network_requests',
      'tabs_context_mcp',
      'tabs_create_mcp',
      'tabs_close_mcp',
      'browser_batch',
      'resize_window',
      'file_upload',
      'upload_image',
      'gif_creator',
    ]) {
      expect(isToolName(name), name).toBe(true);
    }
  });

  it('keeps the three tools Chrome has no equivalent of', () => {
    for (const name of ['wait_for', 'page_info', 'reload']) {
      expect(isToolName(name), name).toBe(true);
    }
  });

  it('does not offer what this project cannot honour', () => {
    for (const name of ['list_connected_browsers', 'select_browser', 'switch_browser', 'shortcuts_execute']) {
      expect(isToolName(name), name).toBe(false);
    }
  });

  it('keeps the internal commands off the public surface', () => {
    for (const name of ['indicator', 'scroll_page']) {
      expect(isToolName(name), name).toBe(false);
      expect(isWireName(name), name).toBe(true);
    }
  });

  it('offers no way to execute code in the page', () => {
    expect(isToolName('javascript_tool')).toBe(false);
    expect(isWireName('javascript_tool')).toBe(false);
  });

  it('rewrites the uploads for the wire, from paths to bytes', () => {
    expect(Object.hasOwn(TOOL_SCHEMAS.file_upload.shape, 'paths')).toBe(true);
    expect(Object.hasOwn(WIRE_SCHEMAS.file_upload.shape, 'files')).toBe(true);
    expect(Object.hasOwn(WIRE_SCHEMAS.file_upload.shape, 'coordinate')).toBe(true);
  });
});

describe('read_page', () => {
  it('spells its parameters the way Chrome does', () => {
    for (const key of ['depth', 'filter', 'max_chars', 'ref_id', 'tabId']) {
      expect(Object.hasOwn(TOOL_SCHEMAS.read_page.shape, key), key).toBe(true);
    }
  });
});

describe('parseTool', () => {
  it('treats a call with no arguments as a call with empty ones', () => {
    const parsed = parseTool('tabs_context_mcp', undefined);

    expect(parsed).toMatchObject({
      call: {
        args: {},
        tool: 'tabs_context_mcp',
      },
      ok: true,
    });
  });

  it('reports what was wrong rather than passing it on', () => {
    const parsed = parseTool('resize_window', {
      height: 10,
      tabId: 1,
      width: 800,
    });

    expect(parsed.ok).toBe(false);
  });
});
