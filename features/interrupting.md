# Interrupting the assistant by voice

Status: built 25 Nov 2026 (D-124). Tried by ear on 28 Nov and found to miss about half the stop words; the reading was changed that day (short stretches are read again with the stop words shown, a clipped wake phrase counts, and the phrase stops a reply in hands-free too). Since D-125 a stop by voice no longer ends the reply: "continue" reads it on; tried by ear from source on 28 Nov, in always listening, and reported working (stop early then continue, several stops in one reply, stop then a new request). Where this brief differs, D-124 and D-125 are right. Hands-free was removed on 28 Nov 2026 (D-126), so interrupting and continuing work in always listening only.

## What the owner asked for

"When the assistant is speaking, I should be able to interrupt it and speak." Asked what should count as an interruption, the owner chose a fixed list of words: "It should stop on phrases like No, Wait, etc." And it should work in both always listening and hands-free.

## What was built

While a reply is under way and the natural voice reads it, the microphone is open in a way that can do one thing: stop the reply. A short stretch of speech that begins with a stop word, or the wake phrase, silences the voice and stops the turn, as the Stop button does. Then the app listens for your request in the ordinary way, in silence.

The words: stop, wait, no, hold on, hang on, pause, quiet, enough, that's enough, never mind, cancel, one moment, one second, excuse me. One filler may come first ("okay, stop").

## Rules it keeps

1. Nothing heard while the app speaks is a request or an answer. What follows the stop word is thrown away.
2. A stop word never answers a confirmation or an approval.
3. The microphone stays off while a confirmation, a request that needs a click or a reminder is read, and while a Mac voice reads anything.
4. The listening page drops everything that is not a stop word; the main process matches again and decides.
5. The chat page cannot say a stop was heard, and cannot be given what was heard.

## The gate, and what it found

The endpointer cannot find the end of your word while the app's own voice is in the microphone, so this needed echo cancelling, which listening had switched off (D-103). Measured before anything was built (`apps/desktop/tests/interrupt-trial/`): with echo cancelling on, sound played by another of the app's windows is taken out completely; a Mac voice is not touched. So only the natural voice can be interrupted. The figures are in D-124.

## Costs the owner should know

- "Wait, make it Tuesday" stops the reply but "make it Tuesday" has to be said again after the beep.
- It stops after you finish the word, not at your first sound.
- Anyone's "stop" stops it, and a reply could stop itself.
- With a Mac voice chosen nothing changes: it cannot be interrupted by voice.
