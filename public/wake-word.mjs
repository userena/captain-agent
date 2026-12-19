// Require a complete name before interpreting the rest as a command. Keep
// the payload verbatim, including the spelling and punctuation in handoffs.
const name = /(?:팡[ \t]*팡|pang[ \t-]*pang|캡[ \t]*틴(?:[ \t]*에이전트)?|captain(?:[ \t-]*agent)?)(?:[ \t]*(?:아|이(?:[ \t]*야)?))?/iu;
const separator = /[ \t,，、:：~～!！?？.。…]/u;
const prefix = new RegExp('^(?:hey[ \\t]+)?'+name.source+'(?:'+separator.source+'+|$)','iu');
const suffix = new RegExp(separator.source+'+'+name.source+separator.source+'*$','iu');

export function stripWakeWord(text) {
  return text.trim().replace(prefix,'');
}

// A name at the end belongs to conversation only. It must not turn a longer
// or quoted utterance into a matching power, light or media command.
export function conversationalText(text) {
  return text.trim().replace(suffix,'');
}

export function wakeAnswer(text) {
  return {reply:/[가-힣]/u.test(text) ? '네, 듣고 있어요! 팡팡이예요.' : 'PangPang here! I’m listening.', motion:'nod'};
}
