export function ownerWord(text) {
  if (typeof text !== 'string') return null;
  const word = text.normalize('NFKC').trim();
  if (/止め|とめ|停止|ストップ|stop/i.test(word)) return 'stop';
  if (/^出して(?:ください)?[。!]{0,3}$/.test(word)) return 'go';
  if (/^再開(?:して(?:ください)?)?[。!]{0,3}$/.test(word)) return 'resume';
  if (/^戻して(?:ください)?[。!]{0,3}$/.test(word)) return 'back';
  return null;
}
