/* Device profile; the online credential is separate from public ID and room token. */
const HokmProfile = (() => {
  const key = 'hokm_profile_v1';
  const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/;
  const valid = p => p && uuid.test(p.playerId) && uuid.test(p.credential)
    && typeof p.nickname === 'string' && p.nickname.trim().length > 0 && p.nickname.length <= 16
    && p.profileVersion === 1 && Number.isSafeInteger(p.registeredAt);
  function load() {
    try { const p = JSON.parse(localStorage.getItem(key)); return valid(p) ? p : null; }
    catch { return null; }
  }
  function newUUID() {
    if (window.crypto?.randomUUID) return crypto.randomUUID();
    if (window.EADAndroid?.newPlayerId) return EADAndroid.newPlayerId();
    const b = crypto.getRandomValues(new Uint8Array(16));
    b[6] = b[6] & 15 | 64;
    b[8] = b[8] & 63 | 128;
    const h = Array.from(b, x => x.toString(16).padStart(2,'0')).join('');
    return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
  }
  function saveName(nickname) {
    const p = {...(load() || {playerId: newUUID(), credential: newUUID(), registeredAt: Date.now(), profileVersion: 1}), nickname: nickname.trim()};
    if (!valid(p)) throw new Error('Invalid profile');
    localStorage.setItem(key, JSON.stringify(p));
    return p;
  }
  return {load, saveName};
})();
