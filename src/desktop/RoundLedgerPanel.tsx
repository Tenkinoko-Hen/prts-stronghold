// 青逝痕 Tenkinoko 制作
import { Fragment } from 'react';
import { ChevronDown, ChevronsUp, Coins, Gift, Layers3, Lock, LockOpen, RefreshCw, UserRound } from 'lucide-react';
import { getPrimaryOperatorAvatar } from '../data/prtsAvatars';
import { EquipIcon } from './EquipIcon';
import { resolveCovenantBondSlug } from './hudTelemetryViewModel';
import { ledgerDetail, ledgerWaitText, readRoundLedger, signedLedgerValue, type LedgerDetail, type RoundLedger } from './roundLedger';

function Change({ value }: { value: number | null }) {
  return <b data-sign={value == null ? undefined : Math.sign(value)}>{signedLedgerValue(value)}</b>;
}

function ActionIcon({ tx }: { tx: LedgerDetail['transactions'][number] }) {
  if (tx.kind === 'equip') return <EquipIcon size={18} name={tx.name} />;
  const avatar = tx.kind === 'op' && tx.name && getPrimaryOperatorAvatar(tx.name);
  if (avatar) return <img src={avatar} alt="" loading="lazy" decoding="async" />;
  const Icon = tx.kind === 'op' ? UserRound : tx.code === 12 ? Coins : tx.code === 11 ? Gift : tx.code === 10
    ? (tx.locked ? Lock : LockOpen) : tx.level != null ? ChevronsUp : RefreshCw;
  return <Icon size={15} aria-hidden />;
}

export function RoundLedgerPanel({ detail, missingLedger, emptyText }: {
  detail: LedgerDetail | null; missingLedger: boolean; emptyText?: string;
}) {
  if (!detail) return <div className="rl-empty">{emptyText ?? (missingLedger
    ? '未采集本局回合明细（需新版底壳）' : '未采集本回合明细')}</div>;
  const { r, phase, seat, start, end, net, balanceLabel, transactions, bonds, funds } = detail;
  return <div className="round-ledger" aria-label="回合明细">
    <div className="rl-head">
      <strong>R{r} · {phase}</strong>
      <span>本人 {seat}号 · 休整开场 <b>{start ?? '—'}</b></span>
      <span>{balanceLabel}余额 <b>{end ?? '—'}</b></span>
      <span>净变化 <Change value={net} /></span>
    </div>
    <div className="rl-columns">
      <div>
        <div className="rl-row rl-label"><strong><Coins size={14} />资金流水</strong><span>变化</span><span>余额</span></div>
        {transactions.map((tx, i) => <Fragment key={i}>
          {i === detail.gapAt && <div className="rl-empty">部分流水未采集</div>}
          <div className="rl-row">
            <span className="rl-item"><ActionIcon tx={tx} /><span>{tx.label}</span></span>
            <Change value={tx.delta} /><b>{tx.balance ?? '—'}</b>
          </div>
        </Fragment>)}
        {detail.gapAt === transactions.length
          ? <div className="rl-empty">部分流水未采集</div>
          : !transactions.length && <div className="rl-empty">{net == null ? '收支未采集' : '暂无流水记录'}</div>}
      </div>
      <div>
        <div className="rl-row rl-bond rl-label">
          <strong><Layers3 size={14} />盟约</strong><span>休整新增</span><span>{balanceLabel}</span><span>战斗峰值</span>
        </div>
        {bonds.map(b => {
          const slug = resolveCovenantBondSlug(b.name);
          return <div className="rl-row rl-bond" key={b.id}>
            <span className="rl-item">{slug && <img src={`/assets/bonds/${slug}.png`} alt="" loading="lazy" decoding="async" />}{b.name}</span>
            <span title={`休整开始 ${b.start ?? '—'} → ${b.open ?? '—'}`}><Change value={b.delta} /></span>
            <span>{b.open ?? '—'}</span>
            <b title={b.parts} className="rl-peak">{b.peak ?? '—'}</b>
          </div>;
        })}
        {!bonds.length && <div className="rl-empty">未采集到有效叠层</div>}
      </div>
    </div>
    {funds.next != null && <div className="rl-funds">
      <strong>R{funds.next} 资金</strong>
      {funds.sources.map((source, i) => <span key={i}>{source}</span>)}
      <strong>{funds.summary}</strong>
    </div>}
  </div>;
}

export function RoundLedgerFold({ ledger, round, mobile = false, emptyText }: {
  ledger?: RoundLedger; round: number; mobile?: boolean; emptyText?: string;
}) {
  return <details className="rl-fold" key={round} open={mobile} data-mobile={mobile}>
    <summary><Coins size={14} />资金与叠层<ChevronDown size={14} /></summary>
    <RoundLedgerPanel detail={ledgerDetail(ledger, round)} missingLedger={!ledger} emptyText={emptyText ?? ledgerWaitText(ledger, round)} />
  </details>;
}

export function MobileRoundLedger({ capture, round }: { capture: object | null | undefined; round: number }) {
  if (!capture || !round) return null;
  if ('round' in capture && typeof capture.round === 'number' && capture.round <= 0) return null;
  const rawLedger = 'round_ledger' in capture ? capture.round_ledger : undefined;
  const ledger = readRoundLedger(rawLedger);
  const hasNewShellLedger = rawLedger != null && typeof rawLedger === 'object' && 'v' in rawLedger && rawLedger.v === 2;
  return <RoundLedgerFold
    ledger={ledger}
    round={round}
    mobile
    emptyText={!ledger && hasNewShellLedger ? '等待本回合明细采集' : undefined}
  />;
}
