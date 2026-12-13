// Admission checks use public data only. A failed request never grants a vote.
async function inspectBook(user, dexs, staked, request, subs = []) {
  const spot = await request({ type: 'spotClearinghouseState', user });
  if (!Array.isArray(spot?.balances)) throw Error('Missing spot balances');
  const rows = [];
  for (let i = 0; i < dexs.length; i += 4) {
    await Promise.all(dexs.slice(i, i + 4).map(async dex => {
      const book = await request({ type: 'clearinghouseState', user, dex });
      if (!Array.isArray(book?.assetPositions)) throw Error('Missing positions');
      for (const { position: p } of book.assetPositions) {
        if (!p.coin || !Number.isFinite(+p.szi) || !(+p.positionValue > 0) || !Number.isFinite(+p.positionValue))
          throw Error('Invalid position');
        if (+p.szi) rows.push({ address: user, coin: p.coin, size: +p.szi,
          usd: +p.positionValue, entry: +p.entryPx || null, liquidation: +p.liquidationPx || null });
      }
    }));
  }
  // Subaccounts provide hedge evidence only. Never count them as independent voters.
  const combined = [...rows], balances = [...spot.balances];
  for (const sub of subs || []) {
    if (!Array.isArray(sub.clearinghouseState?.assetPositions) || !Array.isArray(sub.spotState?.balances))
      throw Error('Incomplete subaccount');
    balances.push(...sub.spotState.balances);
    for (const {position:p} of sub.clearinghouseState.assetPositions) {
      if (!p.coin || !Number.isFinite(+p.szi) || !Number.isFinite(+p.positionValue))
        throw Error('Invalid subaccount position');
      if (+p.szi) combined.push({coin:p.coin,size:+p.szi,usd:Math.abs(+p.positionValue)});
    }
  }
  const reason = hedgeRisk(rows, spot.balances, staked) || hedgeRisk(combined, balances, staked);
  return { rows, reason, ts: Date.now() };
}

async function audit(user, dexs, request, end) {
  const read = type => request({ type, user });
  const subs = await read('subAccounts');
  if (subs !== null && !Array.isArray(subs)) throw Error('Invalid subaccounts');
  const stake = await read('delegatorSummary');
  const staked = +stake.delegated + +stake.undelegated + +stake.totalPendingWithdrawal;
  if (!Number.isFinite(staked)) throw Error('Missing staking data');
  const book = await inspectBook(user, dexs, staked, request, subs);
  if (book.reason) return { reason: book.reason };
  const role = await read('userRole');
  if (role?.role !== 'user') return { reason: 'Non-primary account' };
  const fills = await request({ type: 'userFills', user, aggregateByTime: true });
  if (!Array.isArray(fills)) throw Error('Missing trade history');
  const reason = fillRisk(fills);
  return { reason, staked, hasSubs: !!subs?.length, stats: marketStats(fills, end), audited: Date.now() };
}
