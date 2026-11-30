import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createListenStandIn } from '../../src/main/listen-stand-in';

let dir: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'listen-stand-in-'));
  file = join(dir, 'heard.txt');
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

describe('the stand-in for the microphone', () => {
  it('gives the lines written, without the blank ones, and empties the file', () => {
    writeFileSync(file, 'add milk\n\n  \nremind me at nine\n');
    const standIn = createListenStandIn(file);
    expect(standIn.read()).toEqual(['add milk', 'remind me at nine']);
    expect(readFileSync(file, 'utf8')).toBe('');
    expect(standIn.read()).toEqual([]);
  });

  it('leaves a file of blank lines as it is, unless told to empty it always', () => {
    writeFileSync(file, '\n  \n');
    const standIn = createListenStandIn(file);
    expect(standIn.read()).toEqual([]);
    expect(readFileSync(file, 'utf8')).toBe('\n  \n');
    expect(standIn.read(true)).toEqual([]);
    expect(readFileSync(file, 'utf8')).toBe('');
  });

  it('gives nothing, and makes no file, when there is none to read', () => {
    const standIn = createListenStandIn(file);
    expect(standIn.read()).toEqual([]);
    expect(standIn.read(true)).toEqual([]);
    expect(existsSync(file)).toBe(false);
  });

  it('hands over lines as they are written, only while they are wanted', () => {
    const standIn = createListenStandIn(file, 100);
    const heard: string[] = [];
    let wanted = true;
    standIn.poll(
      () => wanted,
      (line) => heard.push(line),
    );
    writeFileSync(file, 'one\n');
    vi.advanceTimersByTime(100);
    expect(heard).toEqual(['one']);

    // Not wanted: the line stays in the file, unread, until it is wanted again.
    wanted = false;
    writeFileSync(file, 'two\n');
    vi.advanceTimersByTime(300);
    expect(heard).toEqual(['one']);
    expect(readFileSync(file, 'utf8')).toBe('two\n');
    wanted = true;
    vi.advanceTimersByTime(100);
    expect(heard).toEqual(['one', 'two']);
  });

  it('hears nothing more once the poll is stopped, and only the newer of two polls', () => {
    const standIn = createListenStandIn(file, 100);
    const first: string[] = [];
    const second: string[] = [];
    standIn.poll(
      () => true,
      (line) => first.push(line),
    );
    standIn.poll(
      () => true,
      (line) => second.push(line),
    );
    writeFileSync(file, 'one\n');
    vi.advanceTimersByTime(100);
    expect(first).toEqual([]);
    expect(second).toEqual(['one']);

    standIn.stopPoll();
    writeFileSync(file, 'two\n');
    vi.advanceTimersByTime(500);
    expect(second).toEqual(['one']);
    expect(readFileSync(file, 'utf8')).toBe('two\n');
  });
});
