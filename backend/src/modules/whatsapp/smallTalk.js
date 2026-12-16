const LANGUAGES = { english: 'en', urdu: 'ur', 'roman urdu': 'roman_ur' };

/** Read common, affirmative language preferences from customer turns only. */
export function whatsappLanguagePreference(texts) {
  for (const text of texts.toReversed()) {
    if (/^(?:please\s+)?(?:match my language|use whatever language i use)[.!\s]*$/i.test(text))
      return null;
    const english = text.match(
      /(?:^|[.!?\n]\s*)(?:please\s+)?(?:reply|respond|answer|write|speak)\s+(?:to me\s+)?in\s+(roman urdu|urdu|english)\b/i,
    );
    if (english) return LANGUAGES[english[1].toLowerCase()];
    const roman = text.match(
      /(?:^|[.!?\n]\s*)(?:ab se\s+)?(roman urdu|urdu|english)\s+(?:mein|main|me)\s+(?:jawab|reply|baat)\s+(?:do|dein|den|karo|karein)\b/i,
    );
    if (roman) return LANGUAGES[roman[1].toLowerCase()];
    const urdu = text.match(
      /(?:^|[۔؟\n]\s*)(?:اب سے\s+)?(اردو(?: رسم الخط)?|انگریزی|رومن اردو)\s+میں\s+(?:جواب|بات)\s+(?:دیں|دو|کریں)/u,
    );
    if (urdu) return urdu[1] === 'انگریزی' ? 'en' : urdu[1] === 'رومن اردو' ? 'roman_ur' : 'ur';
  }
  return null;
}

const COPY = {
  en: {
    opening: 'Hey! How can I help you today?',
    ongoing: 'How can I help?',
    thanks: 'You’re welcome!',
    ok: 'Got it.',
  },
  roman_ur: {
    opening: 'Wa Alaikum Assalam! Bataiye, kaise madad karun?',
    ongoing: 'Bataiye, kaise madad karun?',
    thanks: 'Koi baat nahi!',
    ok: 'Theek hai.',
  },
  ur: {
    opening: 'وعلیکم السلام! بتائیے، کیسے مدد کروں؟',
    ongoing: 'بتائیے، کیسے مدد کروں؟',
    thanks: 'کوئی بات نہیں!',
    ok: 'ٹھیک ہے۔',
  },
};
const EN_GREETING =
  /^(?:(?:hi|hello|hey|hiya)(?: there| again)?|good (?:morning|afternoon|evening))$/i;
const ROMAN_GREETING = /^(?:as+alaa?m[\s-]*(?:[ou][\s-]*)?alai[kq]um|salaa?m|aoa)$/i;
const URDU_GREETING = /^(?:السلام\s*علیکم|سلام)$/u;

/** Only standalone social turns take this path. Requests and ambiguous replies use Gemini. */
export function whatsappSmallTalk(text, { opening, history, preference }) {
  const normalized = text.trim().replace(/[.!؟?۔،,\s👋😊🙂]+$/u, '');
  const greeting = EN_GREETING.test(normalized)
    ? 'en'
    : ROMAN_GREETING.test(normalized)
      ? 'roman_ur'
      : URDU_GREETING.test(normalized.replace(/\p{Mark}/gu, ''))
        ? 'ur'
        : null;
  if (greeting) {
    const language = preference ?? greeting;
    const message =
      opening && /^hi$/i.test(normalized) && language === 'en'
        ? "Hey! I'm Flo. How can I help?"
        : COPY[language][opening && language === greeting ? 'opening' : 'ongoing'];
    return { message, language };
  }

  const thanks = /^(?:thanks(?: a lot)?|thank you(?: so much)?|cheers)$/i.test(normalized)
    ? 'en'
    : /^(?:(?:ok(?:ay)?\s+)?(?:theek hai\s+)?(?:bohat\s+)?shukriya)$/i.test(normalized)
      ? 'roman_ur'
      : /^(?:بہت\s+)?شکریہ$/u.test(normalized)
        ? 'ur'
        : null;
  if (thanks) {
    const language = preference ?? thanks;
    return { message: COPY[language].thanks, language };
  }

  const acknowledgement = normalized.replace(/\s*👍(?:\p{Emoji_Modifier})?$/u, '');
  if (!/^(?:ok(?:ay)?|got it|theek hai|ٹھیک ہے)?$/iu.test(acknowledgement) || !normalized)
    return null;
  // An acknowledgement in the presence of a draft could mean "submit it".
  if (
    history.some(
      ({ role, text: past }) =>
        role === 'assistant' && /\/account\/requests\/|\?extendTo=/.test(past),
    )
  )
    return null;
  const previous = history.findLast(({ role }) => role === 'user')?.text ?? '';
  const language =
    preference ??
    (acknowledgement === 'ٹھیک ہے'
      ? 'ur'
      : /^theek hai$/i.test(acknowledgement)
        ? 'roman_ur'
        : /^got it$/i.test(acknowledgement)
          ? 'en'
          : /\p{Script=Arabic}/u.test(previous)
            ? 'ur'
            : /\b(?:shukriya|chahiye|aap|hai|liye|kitna|bataiye)\b/i.test(previous)
              ? 'roman_ur'
              : 'en');
  return { message: COPY[language].ok, language };
}
