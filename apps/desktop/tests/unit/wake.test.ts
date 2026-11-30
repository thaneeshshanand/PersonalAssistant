import { describe, expect, it } from 'vitest';
import { matchWake } from '../../src/listen/wake';

const PHRASE = 'Hey Assistant';

describe('the wake phrase', () => {
  it('wakes on the phrase alone, as Whisper writes it', () => {
    for (const heard of ['Hey Assistant.', 'Hey, assistant.', 'Hey assistant!', 'hey ASSISTANT']) {
      expect(matchWake(heard, PHRASE), heard).toEqual({ rest: '', pieces: 2 });
    }
  });

  it('passes out the words after the phrase as they were heard', () => {
    expect(matchWake('Hey Assistant, add buy milk to my list.', PHRASE)?.rest).toBe('add buy milk to my list.');
    expect(matchWake("Hey, Assistant's, when is my sister's birthday?", PHRASE)?.rest).toBe("when is my sister's birthday?");
  });

  it('allows a filler first and small mis-hearings of the longer word', () => {
    expect(matchWake('Oh, hey assistant, what is on today?', PHRASE)?.rest).toBe('what is on today?');
    expect(matchWake('Hey assistants', PHRASE)).not.toBeNull();
  });

  it('counts the ways the owner\'s "hey" was heard in step 1', () => {
    for (const heard of ['He is assistant.', 'Here assistant add milk', 'Here is assistant', 'Here you assistant', 'He assistant']) {
      expect(matchWake(heard, PHRASE), heard).not.toBeNull();
    }
    expect(matchWake('Here assistant add milk to my list', PHRASE)?.rest).toBe('add milk to my list');
  });

  it('does not wake on talk that merely mentions the name, or on other names', () => {
    for (const heard of [
      'The assistant said no.',
      'My assistant is on holiday.',
      'Okay, assistant.',
      'Hey Siri, what time is it?',
      'Hey, that is a stunt.',
      'He is a student.',
      'Hey you, come here.',
      'Assistant, add milk.',
      'I asked him: hey assistant, add milk.',
      '',
    ]) {
      expect(matchWake(heard, PHRASE), heard).toBeNull();
    }
  });

  it('takes the short first word exactly', () => {
    expect(matchWake('Hi assistant', PHRASE)).toBeNull();
    expect(matchWake('Hey Juniper, add milk', 'Hey Juniper')?.rest).toBe('add milk');
    expect(matchWake('Hey Junior, add milk', 'Hey Juniper')).toBeNull();
  });

  it('extends the spellings of "hey" only to a phrase that starts with it', () => {
    expect(matchWake('Here computer', 'Hello Computer')).toBeNull();
    expect(matchWake('Hello computer, list todos', 'Hello Computer')?.rest).toBe('list todos');
  });

  it('takes a name heard in pieces when they spell it exactly, and no more letters wrong than before', () => {
    const phrase = 'Hey Alfred';
    expect(matchWake('Hey, Alfred.', phrase)).toEqual({ rest: '', pieces: 2 });
    expect(matchWake('Hey Al Fred, add milk', phrase)).toEqual({ rest: 'add milk', pieces: 3 });
    expect(matchWake('Hey, Al-Fred.', phrase)).toEqual({ rest: '', pieces: 2 });
    expect(matchWake('He is al fred what is on today', phrase)?.rest).toBe('what is on today');
    expect(matchWake('Hey assist ant, add milk', PHRASE)?.rest).toBe('add milk');
    // One letter of six may differ when the name is heard as one word; in pieces, none.
    expect(matchWake('Hey Alfrid', phrase)).not.toBeNull();
    for (const heard of ['Hey Al Frid', 'Hey Alfie', 'Hey Fred', 'Hey Albert', 'Hey, all friends are here', 'Hi Alfred', 'Hey, offered it to me']) {
      expect(matchWake(heard, phrase), heard).toBeNull();
    }
  });

  it('does not wake on a near miss because its words can be run together', () => {
    for (const heard of [
      'Hey, assist him with that',
      'Hey, assist a friend',
      'Hey, assist an old man',
      'Hey, assist and tell',
      'Hey, a system is down',
      'He is a student of mine',
      'Hey as I sit and think',
    ]) {
      expect(matchWake(heard, PHRASE), heard).toBeNull();
    }
  });

  it('works for a phrase in another language', () => {
    expect(matchWake('Bonjour Maison, ajoute du lait', 'Bonjour Maison')?.rest).toBe('ajoute du lait');
  });
});
