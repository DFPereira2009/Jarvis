import test from 'node:test';
import assert from 'node:assert/strict';
import { createInitialState } from './seed';

const INITIAL_STATE = createInitialState();
import {
  AGENT_THEME_REGISTRY,
  getAgentThemeCssVars,
  resolveActiveAgent,
  resolveAgentTheme,
} from './agentThemes';
import {
  AdaptiveVoiceController,
  DEFAULT_VOICE_IDLE_RETURN_MS,
  deriveVoiceUiState,
  formatVoiceStateLabel,
} from './voiceInterface';
import { validateAppearancePatch } from '../../server/security/validation';

test('voiceInterface: state derivation and 5s adaptive idle-return lifecycle without flicker', async () => {
  assert.equal(DEFAULT_VOICE_IDLE_RETURN_MS, 5000);
  assert.equal(deriveVoiceUiState({ voiceState: 'LISTENING', sending: false }), 'listening');
  assert.equal(deriveVoiceUiState({ voiceState: 'IDLE', sending: true }), 'processing');
  assert.equal(deriveVoiceUiState({ voiceState: 'SPEAKING', sending: false }), 'speaking');
  assert.equal(deriveVoiceUiState({ voiceState: 'IDLE', sending: false }), 'idle');
  assert.equal(formatVoiceStateLabel('listening'), 'Listening');
  assert.equal(formatVoiceStateLabel('processing'), 'Processing');
  assert.equal(formatVoiceStateLabel('speaking'), 'Speaking');
  assert.equal(formatVoiceStateLabel('idle'), 'Standby');

  const controller = new AdaptiveVoiceController(60);
  try {
    const events: Array<{ uiState: string; expanded: boolean; orbCompact: boolean }> = [];
    controller.subscribe((snap) =>
      events.push({ uiState: snap.uiState, expanded: snap.expanded, orbCompact: snap.orbCompact })
    );

    assert.equal(controller.getSnapshot().expanded, false);
    assert.equal(controller.getSnapshot().orbCompact, false);

    // Voice starts -> expands inline and scales orb compact
    let snap = controller.update('listening', 'voice');
    assert.equal(snap.expanded, true);
    assert.equal(snap.orbCompact, true);

    snap = controller.update('processing', 'voice');
    assert.equal(snap.expanded, true);
    assert.equal(snap.uiState, 'processing');

    // collapseNow must not interrupt active speech or processing
    assert.equal(controller.collapseNow().expanded, true);

    snap = controller.update('speaking', 'voice');
    assert.equal(snap.expanded, true);
    assert.equal(snap.uiState, 'speaking');

    // Returns to idle -> starts timer, stays expanded during delay window
    snap = controller.update('idle', 'voice');
    assert.equal(snap.expanded, true);
    assert.equal(snap.returningToIdle, true);

    // Re-engaging voice before delay ends cancels timer with zero collapse flicker
    await new Promise((r) => setTimeout(r, 25));
    snap = controller.update('listening', 'voice');
    assert.equal(snap.expanded, true);
    assert.equal(snap.returningToIdle, false);

    await new Promise((r) => setTimeout(r, 55));
    assert.equal(controller.getSnapshot().expanded, true);

    // Returning to idle cleanly collapses once timer finishes
    controller.update('idle', 'voice');
    await new Promise((r) => setTimeout(r, 85));
    assert.equal(controller.getSnapshot().expanded, false);
    assert.equal(controller.getSnapshot().orbCompact, false);
    assert.equal(controller.getSnapshot().returningToIdle, false);
    assert.ok(events.length >= 4);
  } finally {
    controller.dispose();
  }
});

test('voiceInterface: text commands do not unexpectedly engage voice layout', () => {
  const controller = new AdaptiveVoiceController(50);
  try {
    const snap = controller.update('processing', 'text');
    assert.equal(snap.expanded, false);
    assert.equal(snap.orbCompact, false);
    assert.equal(snap.voiceEngaged, false);
  } finally {
    controller.dispose();
  }
});

test('agentThemes: MCU-inspired registry covers all existing agents with distinct accents and dual-theme CSS vars', () => {
  const jarvis = resolveActiveAgent(INITIAL_STATE.agents, 'agent-main');
  const friday = resolveActiveAgent(INITIAL_STATE.agents, 'agent-windows');
  const ultron = resolveActiveAgent(INITIAL_STATE.agents, 'agent-qa');
  const vision = resolveActiveAgent(INITIAL_STATE.agents, 'agent-pm');

  assert.equal(jarvis.name, 'J.A.R.V.I.S.');
  assert.equal(friday.name, 'F.R.I.D.A.Y.');
  assert.equal(ultron.name, 'U.L.T.R.O.N.');
  assert.equal(vision.name, 'V.I.S.I.O.N.');

  // Exact primary MCU color mapping requirements
  assert.match(AGENT_THEME_REGISTRY['agent-main'].emblem.inspiration, /Blue \/ Cyan/i);
  assert.match(AGENT_THEME_REGISTRY['agent-windows'].emblem.inspiration, /Violet \/ Purple/i);
  assert.match(AGENT_THEME_REGISTRY['agent-qa'].emblem.inspiration, /Crimson \/ Red/i);
  assert.match(AGENT_THEME_REGISTRY['agent-pm'].emblem.inspiration, /Green/i);

  const primaryAccents = new Set<string>();
  for (const agent of INITIAL_STATE.agents) {
    const theme = resolveAgentTheme(agent.id, agent);
    assert.equal(theme.agentId, agent.id);
    assert.ok(theme.quickActions.length >= 2, `Missing quick actions for ${agent.id}`);
    assert.ok(theme.tokens.dark.titleText);
    assert.ok(theme.tokens.light.titleText);
    primaryAccents.add(theme.primaryAccent);
  }
  // Every default agent gets its own distinct accent hex
  assert.equal(primaryAccents.size, INITIAL_STATE.agents.length);

  // Unknown custom agent resolves cleanly without crashing
  const customTheme = resolveAgentTheme('agent-custom-xyz', {
    ...INITIAL_STATE.agents[0],
    id: 'agent-custom-xyz',
    name: 'Atlas',
    isCustom: true,
  });
  assert.equal(customTheme.emblem.code, 'ATL');

  const darkVars = getAgentThemeCssVars(AGENT_THEME_REGISTRY['agent-qa'], 'dark');
  const lightVars = getAgentThemeCssVars(AGENT_THEME_REGISTRY['agent-qa'], 'light');
  assert.equal(darkVars['--jarvis-accent'], AGENT_THEME_REGISTRY['agent-qa'].primaryAccent);
  assert.notEqual(darkVars['--jarvis-bg-radial'], lightVars['--jarvis-bg-radial']);
});

test('appearance persistence: validates selectedAgentId, colorScheme, reducedMotion and rejects invalid inputs', () => {
  assert.equal(INITIAL_STATE.appearance.selectedAgentId, 'agent-main');
  assert.equal(INITIAL_STATE.appearance.colorScheme, 'dark');

  const validPatch = validateAppearancePatch({
    selectedAgentId: 'agent-windows',
    colorScheme: 'light',
    reducedMotion: true,
  });
  assert.deepEqual(validPatch, {
    ok: true,
    value: {
      selectedAgentId: 'agent-windows',
      colorScheme: 'light',
      reducedMotion: true,
    },
  });

  const badAgent = validateAppearancePatch({ selectedAgentId: '../bad/path' });
  assert.equal(badAgent.ok, false);

  const badScheme = validateAppearancePatch({ colorScheme: 'neon' });
  assert.equal(badScheme.ok, false);
});
