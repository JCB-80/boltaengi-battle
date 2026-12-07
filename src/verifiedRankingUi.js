// The lobby's online board contains only the server's verified match results.
export function initVerifiedRankingUi({ onlineClient }) {
  const open = document.getElementById('verifiedRankOpenBtn');
  const modal = document.getElementById('verifiedRankModal');
  const close = document.getElementById('verifiedRankCloseBtn');
  const refresh = document.getElementById('verifiedRankRefreshBtn');
  const summary = document.getElementById('verifiedMyRank');
  const list = document.getElementById('verifiedRankList');
  if (!open || !modal || !close || !refresh || !summary || !list) return;
  let requestGeneration = 0;

  async function load() {
    const generation = ++requestGeneration;
    const account = onlineClient.getActiveAccountAuth?.();
    summary.textContent = '순위를 불러오는 중...';
    list.replaceChildren();
    refresh.disabled = true;
    try {
      const response = await fetch('/api/battle/leaderboard', {
        cache: 'no-store', headers: account?.accountToken ? {Authorization: `Bearer ${account.accountToken}`} : {},
      });
      if (!response.ok) throw new Error('LEADERBOARD_UNAVAILABLE');
      const data = await response.json();
      if (generation !== requestGeneration) return;
      const myRank = data.myRank;
      let myNick = myRank?.nickname || '';
      if (!myNick) {
        try {
          myNick = JSON.parse(localStorage.getItem('boltaengi_social_session_v2') || 'null')?.nickname || '';
        } catch {}
      }
      if (!myNick) {
        try {
          myNick = JSON.parse(localStorage.getItem('puffpuff_user_profile_v1') || 'null')?.nickname || '';
        } catch {}
      }
      const idPrefix = myNick ? `🏆 랭킹ID: ${myNick} · ` : '';
      summary.textContent = myRank
        ? `${idPrefix}내 순위 ${myRank.rank}위 · ${myRank.score}점 · ${myRank.matches}전 ${myRank.wins}승`
        : account ? `${idPrefix}아직 집계된 온라인 대전 기록이 없습니다.` : `${idPrefix}내 순위는 계정 확인 후 볼 수 있습니다.`;
      const rows = Array.isArray(data.leaderboard) ? data.leaderboard : [];
      if (!rows.length) {
        const empty = document.createElement('p');
        empty.textContent = '아직 집계된 온라인 대전이 없습니다.';
        list.append(empty);
      } else {
        for (const item of rows) {
          const row = document.createElement('div'); row.className = 'verified-rank-row';
          const rank = document.createElement('span'); rank.className = 'rank-value'; rank.textContent = `${item.rank}위`;
          const name = document.createElement('span'); name.className = 'rank-name'; name.textContent = item.nickname || item.userId || '플레이어';
          const value = document.createElement('span'); value.className = 'rank-value';
          value.textContent = `${item.score}점 · ${item.matches}전 ${item.wins}승`;
          row.append(rank, name, value); list.append(row);
        }
      }
    } catch {
      if (generation === requestGeneration) summary.textContent = '온라인 순위를 불러오지 못했습니다. 연결을 확인해 주세요.';
    } finally {
      if (generation === requestGeneration) refresh.disabled = false;
    }
  }

  open.addEventListener('click', () => { modal.classList.remove('hidden'); void load(); });
  refresh.addEventListener('click', () => { void load(); });
  close.addEventListener('click', () => { requestGeneration++; refresh.disabled = false; modal.classList.add('hidden'); });
}
