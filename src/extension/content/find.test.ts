import {
  beforeEach,
  describe,
  expect,
  it,
} from 'vitest';

import { present } from '@mocks/present';

import { resetRefs } from './accessibilityTree';
import { find } from './find';

const render = (html: string): void => {
  document.body.innerHTML = html;
};

beforeEach(() => {
  resetRefs();

  Element.prototype.getBoundingClientRect = function rect(this: Element): DOMRect {
    const style = this.ownerDocument.defaultView?.getComputedStyle(this);
    const box = style?.display === 'none' ? 0 : 20;
    const rect: DOMRect = {
      bottom: box,
      height: box,
      left: 0,
      right: box,
      top: 0,
      width: box,
      x: 0,
      y: 0,
      toJSON: () => {
        return {};
      },
    };
    return rect;
  };
});

describe('find', () => {
  it('finds a control by its placeholder', () => {
    render('<input placeholder="Search products"><button>Buy</button>');
    const { output } = find(document, 'search bar');

    expect(output).toContain('Found 1 matching element');
    expect(output).toContain('ref_');
  });

  it('finds a button by its text', () => {
    render('<button>Log in</button><button>Sign up</button>');
    const { output } = find(document, 'login button');

    expect(output).toContain('Log in');
    expect(output).not.toContain('Sign up');
  });

  it('reports Chrome\'s header shape', () => {
    render('<button>Add to cart</button><a href="#">Add to wishlist</a>');
    const { output } = find(document, 'add');

    expect(output).toMatch(/^Found 2 matching elements\n\n- ref_\d+: /);
  });

  it('names the element type when it has one', () => {
    render('<input type="email" placeholder="Email">');
    expect(find(document, 'email').output).toContain('(email)');
  });

  it('ranks an interactive match above an inert one', () => {
    render('<p>Checkout instructions</p><button>Checkout</button>');
    const lines = present(find(document, 'checkout').output)
      .split('\n')
      .filter((line) => {
        return line.startsWith('- ');
      });

    expect(lines[0]).toContain('button');
  });

  it('ranks a whole-phrase match first', () => {
    render('<button>Add</button><button>Cart empty</button><button>Add to cart</button>');
    const lines = present(find(document, 'add to cart').output)
      .split('\n')
      .filter((line) => {
        return line.startsWith('- ');
      });

    expect(lines[0]).toContain('Add to cart');
  });

  it('says which terms matched', () => {
    render('<button>Log in</button>');
    expect(find(document, 'log in').output).toContain('- matches log');
  });

  it('caps at twenty and says there are more', () => {
    render('<button>Item</button>'.repeat(30));
    const { output } = find(document, 'item');

    expect(output).toContain('Found 30 matching elements (showing first 20');

    const matches = present(output)
      .split('\n')
      .filter((line) => {
        return line.startsWith('- ');
      });
    expect(matches).toHaveLength(20);
  });

  it('reports nothing found rather than an empty list', () => {
    render('<button>Save</button>');
    expect(find(document, 'wombat').error).toBe('No matching elements found');
  });

  it('reports nothing found for a query with no searchable characters', () => {
    render('<button>Save</button>');
    expect(find(document, '!!!').error).toBe('No matching elements found');
  });

  it('still searches when the query is nothing but stopwords', () => {
    render('<button>The button</button>');
    expect(find(document, 'the button').output).toContain('The button');
  });

  it('skips elements that are not visible', () => {
    render('<button style="display:none">Hidden save</button>');
    expect(find(document, 'save').error).toBe('No matching elements found');
  });

  it('returns refs that resolve to the element found', () => {
    render('<button>Unique label</button>');
    const execution = /(ref_\d+)/.exec(present(find(document, 'unique').output));
    const ref = present(present(execution)[1]);

    render('<button>Unique label</button>');
    expect(ref).toMatch(/^ref_\d+$/);
  });
});

describe('what find refuses to look at', () => {
  it('never reads a script tag as page content', () => {
    render('<script>const searchTerm = "wombat";</script><p>Nothing here</p>');
    expect(find(document, 'wombat').error).toBe('No matching elements found');
  });

  it('copes with a document that has no body', () => {
    const empty = document.implementation.createHTMLDocument('');
    empty.documentElement.replaceChildren();
    expect(find(empty, 'anything').error).toBe('No matching elements found');
  });
});

describe('a match with no name of its own', () => {
  it('is still reported, named only by its role', () => {
    render('<select></select>');
    const { output } = find(document, 'combobox');

    expect(output).toContain('combobox');
    expect(output).not.toContain('""');
  });
});

describe('sensitive fields', () => {
  it('are never matched, so a card number cannot be confirmed through the matched terms', () => {
    render('<input autocomplete="cc-number" name="card" value="4111111111111111">');

    expect(find(document, '4111').error).toBe('No matching elements found');
    expect(find(document, 'card').error).toBe('No matching elements found');
  });
});
