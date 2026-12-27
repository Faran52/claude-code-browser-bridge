import {
  describe,
  expect,
  it,
} from 'vitest';

import { TOOL_DESCRIPTIONS, TOOL_NAMES } from './toolDescriptions';
import {
  isToolName,
  isWireName,
  parseTool,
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
    const items = [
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
    ];

    for (const name of items) {
      const isKnownTool = isToolName(name);
      expect(isKnownTool, name).toBe(true);
    }
  });

  it('keeps the three tools Chrome has no equivalent of', () => {
    const items = [
      'wait_for',
      'page_info',
      'reload',
    ];

    for (const name of items) {
      const isKnownTool = isToolName(name);
      expect(isKnownTool, name).toBe(true);
    }
  });

  it('does not offer what this project cannot honour', () => {
    const items = [
      'list_connected_browsers',
      'select_browser',
      'switch_browser',
      'shortcuts_execute',
    ];

    for (const name of items) {
      const isKnownTool = isToolName(name);
      expect(isKnownTool, name).toBe(false);
    }
  });

  it('keeps the internal commands off the public surface', () => {
    const items = ['indicator', 'scroll_page'];

    for (const name of items) {
      const isKnownTool = isToolName(name);
      expect(isKnownTool, name).toBe(false);
      const nameIsWireName = isWireName(name);
      expect(nameIsWireName, name).toBe(true);
    }
  });

  it('offers no way to execute code in the page', () => {
    const javascriptToolIsToolName = isToolName('javascript_tool');
    expect(javascriptToolIsToolName).toBe(false);
    const javascriptToolIsWireName = isWireName('javascript_tool');
    expect(javascriptToolIsWireName).toBe(false);
  });

  it('rewrites the uploads for the wire, from paths to bytes', () => {
    const shapeHasOwn = Object.hasOwn(TOOL_SCHEMAS.file_upload.shape, 'paths');
    expect(shapeHasOwn).toBe(true);
    const nextShapeHasOwn = Object.hasOwn(WIRE_SCHEMAS.file_upload.shape, 'files');
    expect(nextShapeHasOwn).toBe(true);
    const laterShapeHasOwn = Object.hasOwn(WIRE_SCHEMAS.file_upload.shape, 'coordinate');
    expect(laterShapeHasOwn).toBe(true);
  });
});

describe('read_page', () => {
  it('spells its parameters the way Chrome does', () => {
    const items = [
      'depth',
      'filter',
      'max_chars',
      'ref_id',
      'tabId',
    ];

    for (const key of items) {
      const shapeHasOwn = Object.hasOwn(TOOL_SCHEMAS.read_page.shape, key);
      expect(shapeHasOwn, key).toBe(true);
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
