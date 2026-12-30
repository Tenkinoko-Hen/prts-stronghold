import React, { useState } from 'react';
import { Ban, ChevronRight, Search, X } from 'lucide-react';
import { ESCAPE_PRIORITY, useEscapeLayer } from '../shared/escapeStack';
import type { HudOverlayBridge } from './battleReports';
import { PHONE_BOT, type DispatchContext } from './dispatchAdvisor';
import { BanDetails, Direction, ItemBar, PhoneOptions, Results, Roster, useDispatch, useDispatchMatch } from './DispatchAdvisorView';
import { openHudDispatch } from './hudCommandBridge';

interface Props {
  context: DispatchContext;
  hud?: Pick<HudOverlayBridge, 'dispatchAction'>;
}

function HudSession({ context, hud }: Props) {
  const { model, update } = useDispatch({ context }, true);
  const { route, rules, target, error, scenario } = model;
  const [panel, setPanel] = useState<'' | 'pick' | 'bans'>('');
  const [failed, setFailed] = useState(false);
  const close = () => setPanel('');
  useEscapeLayer(!!panel, ESCAPE_PRIORITY.POPOVER, close);
  const open = async () => {
    const carrier = route?.source;
    const sent = await openHudDispatch(hud, {
      matchId: context.report?.match ?? undefined, item: rules.item, forward: rules.forward,
      pick: (rules.forward ? carrier : target)?.name ?? '', source: rules.forward ? '' : carrier?.name ?? '',
      special: carrier?.charId === PHONE_BOT, elite: rules.elite, allTiers: rules.allTiers,
    }).catch(() => false);
    setFailed(!sent);
  };
  return <div className="da da-hud">
    <ItemBar compact model={model} update={patch => { close(); update(patch); }} />
    <div className="da-row da-tools">
      {!error && <>
        <Direction model={model} update={patch => { setPanel(!patch.forward && !patch.pick ? 'pick' : ''); update(patch); }} />
        {!rules.forward && <button aria-label="选择目标干员" aria-expanded={panel === 'pick'}
          onClick={() => setPanel(panel === 'pick' ? '' : 'pick')}><Search />{target?.name ?? '选择目标干员'}</button>}
        <button aria-expanded={panel === 'bans'} onClick={() => setPanel(panel === 'bans' ? '' : 'bans')}>
          <Ban />自动禁选 {scenario.bans.length + model.excluded.size}
        </button>
        <span>{scenario.level} 本</span>
      </>}
      <button className="da-end" onClick={open}>完整推演<ChevronRight /></button>
    </div>
    {failed && <div role="status">未能打开主窗，请从卫戍图鉴进入调度推演。</div>}
    {error ? <div className="da-empty">{error}</div> : panel === 'bans' ? <>
      <BanDetails model={model} /><button onClick={close}><X />返回推演</button>
    </> : <>
      <PhoneOptions model={model} update={update} />
      {panel === 'pick' ? <Roster compact model={model} select={op => {
        update({ forward: false, special: false, pick: op.name, source: '' }); close();
      }} /> : <Results compact model={model} update={update} />}
    </>}
  </div>;
}

export default function HudDispatchPanel(props: Props) {
  return <HudSession key={useDispatchMatch(props.context).key} {...props} />;
}
