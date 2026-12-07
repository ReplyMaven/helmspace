import { describe, expect, it } from 'vitest';
import { hexColor, SWATCH_NAMES, SWATCHES } from '../src/components/ColorPicker';

describe('label colours', () => {
  it('reads a typed hex code, with or without the #, short or long', () => {
    expect(hexColor('#7dd3fc')).toBe('#7DD3FC');
    expect(hexColor(' 7DD3FC ')).toBe('#7DD3FC');
    expect(hexColor('#7df')).toBe('#77DDFF');
    for (const bad of ['', '#', '#12', '#12345', '#1234567', 'red', 'url(x)']) expect(hexColor(bad), bad).toBeNull();
  });

  it('offers sixteen colours, each named, each one the server takes', () => {
    expect(new Set(SWATCHES).size).toBe(16);
    for (const c of SWATCHES) {
      expect(c).toMatch(/^#[0-9A-F]{6}$/);
      expect(SWATCH_NAMES[c]).toBeTruthy();
    }
  });
});
