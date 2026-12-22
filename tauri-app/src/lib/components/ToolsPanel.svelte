<script lang="ts">
  import {
    saveData,
    loadCount,
    sidecarWithProblems,
    integrity,
    removeRoutesToFile,
    resetSaveState,
    restoreRoutesAnyway,
    restoreRoutesFromFile,
    simplifyTrack,
  } from '../stores/save';
  import { showToast } from '../stores/ui';
  import type { IntegrityReport, RestoreResult } from '@metro-savefile-doctor/core';
  import NeonButton from './NeonButton.svelte';

  let removeTrains = true;
  let resetTime = true;
  let clearTrackEditSession = true;

  let busy = false;
  let lines: string[] = [];
  let restored: RestoreResult | null = null;
  let check: IntegrityReport | null = null;

  $: trainCount = $saveData?.data.trains?.length ?? 0;
  $: routeCount = $saveData?.data.routes?.length ?? 0;
  $: trackEditOpen = Boolean($saveData?.data.trackEditSession);
  $: checkFailed =
    check !== null &&
    check.missingTracks + check.pathGaps + check.missingSignalRefs + check.signalsHeldByMissingTrains > 0;

  function clearReport(_load: number) {
    lines = [];
    restored = null;
    check = null;
  }
  $: clearReport($loadCount);

  function report(message: string, newLines: string[], result: RestoreResult | null = null) {
    lines = newLines;
    restored = result;
    check = integrity();
    showToast(`${message} (not saved yet)`, 'success', 4000);
  }

  /** Runs a tool with the buttons disabled, and shows what went wrong if it fails */
  async function run(name: string, tool: () => void | Promise<void>) {
    busy = true;
    await new Promise((resolve) => setTimeout(resolve, 30)); // let the buttons redraw
    try {
      await tool();
    } catch (err) {
      showToast(`${name} failed: ${err}`, 'error', 5000);
    } finally {
      busy = false;
    }
  }

  function reset() {
    if (!removeTrains && !resetTime && !clearTrackEditSession) return;
    const result = resetSaveState({ removeTrains, resetTime, clearTrackEditSession });
    if (!result) return;
    const done: string[] = [];
    if (removeTrains) {
      const holds = result.occupationsCleared + result.reservationsCleared;
      done.push(`Removed ${result.trainsRemoved} running trains, released ${holds} signal holds`);
    }
    if (resetTime) {
      done.push(`Game time ${result.gameTimeBefore}s → 0, play time ${result.playTimeBefore}s → 0`);
    }
    if (clearTrackEditSession) {
      done.push(
        result.trackEditSessionCleared
          ? 'Track-edit popup cleared (stays paused)'
          : 'No track-edit popup to clear'
      );
    }
    report('Save reset', done);
  }

  async function removeRoutes() {
    const result = await removeRoutesToFile();
    if (!result) return;
    report('Routes removed', [
      `Removed ${result.routes} routes`,
      `Kept in ${result.path.split(/[\\/]/).pop()}`,
      'Keep that file: RESTORE ROUTES needs it',
    ]);
  }

  async function restoreRoutes() {
    const result = await restoreRoutesFromFile();
    if (!result) return;
    if (result.applied) {
      report(`Restored ${result.routesTotal} routes`, [], result);
    } else {
      lines = [];
      restored = result;
      check = null;
      showToast('Routes NOT restored: see the problems listed', 'error', 5000);
    }
  }

  function restoreAnyway() {
    const result = restoreRoutesAnyway();
    if (result) report(`Restored ${result.routesTotal} routes anyway`, [], result);
  }

  function simplify() {
    const result = simplifyTrack();
    if (!result) return;
    if (!result.ok) {
      lines = [result.error ?? 'Simplify failed', ...result.problems.slice(0, 6)];
      restored = null;
      check = null;
      showToast('Track not simplified', 'error', 5000);
      return;
    }
    const n = (value: number) => value.toLocaleString();
    const kept = Object.entries(result.skipped)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([reason, count]) => `${reason} ${count}`);
    report('Track simplified', [
      `Track pieces ${n(result.tracksBefore)} → ${n(result.tracksAfter)} (${n(result.groupsCombined)} joins removed)`,
      `Points ${n(result.pointsBefore)} → ${n(result.pointsAfter)}, largest shift ${result.maxPointShift.toFixed(2)} m`,
      ...(kept.length ? [`Joins kept: ${kept.join(', ')}`] : []),
      ...result.messages,
    ]);
  }
</script>

<div class="tools-panel">
  <h3 class="panel-title">SHORTCUTS</h3>

  <div class="section">
    <div class="section-title">SAVE RESET</div>
    <label class="check">
      <input type="checkbox" bind:checked={removeTrains} /> Delete running trains ({trainCount})
    </label>
    <label class="check">
      <input type="checkbox" bind:checked={resetTime} /> Game time and play time to 0
    </label>
    <label class="check">
      <input type="checkbox" bind:checked={clearTrackEditSession} /> Clear track-edit popup{trackEditOpen
        ? ' (open)'
        : ''}
    </label>
    <NeonButton color="orange" small disabled={busy} on:click={() => run('Reset', reset)}>
      RESET SAVE
    </NeonButton>
  </div>

  <div class="section">
    <div class="section-title">ROUTES ({routeCount})</div>
    <div class="row">
      <NeonButton
        color="red"
        small
        disabled={busy || routeCount === 0}
        on:click={() => run('Remove', removeRoutes)}
      >
        REMOVE ROUTES
      </NeonButton>
      <NeonButton color="green" small disabled={busy} on:click={() => run('Restore', restoreRoutes)}>
        RESTORE ROUTES
      </NeonButton>
    </div>
    <span class="hint">
      Remove saves the routes to a .routes.json file. Restore puts them back, fixing split track.
    </span>
  </div>

  <div class="section">
    <div class="section-title">TRACK GEOMETRY</div>
    <NeonButton
      color="cyan"
      small
      disabled={busy || trackEditOpen}
      on:click={() => run('Simplify', simplify)}
    >
      SIMPLIFY TRACK
    </NeonButton>
    <span class="hint">
      {#if trackEditOpen}
        Clear the track-edit popup first.
      {:else}
        Drops points within 0.5 m and joins running track pieces where nothing sits between them.
        Stations, crossovers and junctions stay as they are.
      {/if}
    </span>
  </div>

  {#if lines.length || restored || check}
    <div class="report">
      {#each lines as line}
        <div class="ok">{line}</div>
      {/each}

      {#if restored}
        <div class={restored.applied ? 'ok' : 'bad'}>
          {restored.applied ? 'Restored' : 'Checked'}
          {restored.routesTotal} routes: {restored.repaired.length} repaired, {restored.problems.length}
          with problems
        </div>
        {#each restored.repaired as { route, messages }}
          <div>
            <span class="route">{route}</span>: {messages.length} fix{messages.length === 1 ? '' : 'es'}
          </div>
        {/each}
        {#each restored.problems as { route, messages }}
          <div class="bad">
            <span class="route">{route}</span>
            {#each messages.slice(0, 4) as message}
              <div class="message">{message}</div>
            {/each}
            {#if messages.length > 4}
              <div class="message">…and {messages.length - 4} more</div>
            {/if}
          </div>
        {/each}
        {#if restored.missingStations}
          <div class="bad">{restored.missingStations} stations the routes use are gone</div>
        {/if}
        {#if restored.missingFareGroups.length}
          <div class="bad">Fare groups gone: {restored.missingFareGroups.join(', ')}</div>
        {/if}
        {#if !restored.applied && $sidecarWithProblems}
          <NeonButton color="red" small disabled={busy} on:click={restoreAnyway}>
            RESTORE ANYWAY
          </NeonButton>
        {/if}
      {/if}

      {#if check}
        <div class={checkFailed ? 'bad' : 'ok'}>
          Check: {check.routes} routes, {check.missingTracks} missing track, {check.pathGaps} gaps,
          {check.missingSignalRefs} missing signals, {check.signalsHeldByMissingTrains} stuck signal holds
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .tools-panel {
    background: var(--bg-panel);
    border: 1px solid var(--neon-orange);
    padding: 16px;
  }

  .panel-title {
    font-family: var(--font-pixel);
    font-size: 0.65rem;
    color: var(--neon-orange);
    text-shadow: 0 0 5px var(--neon-orange);
    margin-bottom: 16px;
  }

  .section {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
    margin-bottom: 16px;
  }

  .section-title {
    font-family: var(--font-pixel);
    font-size: 0.5rem;
    color: var(--text-dim);
  }

  .check {
    font-family: var(--font-terminal);
    font-size: 0.9rem;
    display: flex;
    align-items: center;
    gap: 6px;
    cursor: pointer;
  }

  .check input {
    accent-color: var(--neon-orange);
  }

  .row {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }

  .hint {
    font-family: var(--font-terminal);
    font-size: 0.8rem;
    color: var(--text-muted);
  }

  .report {
    border-top: 1px dashed var(--text-dim);
    padding-top: 10px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 260px;
    overflow-y: auto;
    font-family: var(--font-terminal);
    font-size: 0.85rem;
  }

  .ok {
    color: var(--neon-green);
  }

  .bad {
    color: var(--neon-red);
  }

  .route {
    color: var(--neon-cyan);
  }

  .message {
    padding-left: 10px;
    color: var(--text-dim);
    word-break: break-all;
  }
</style>
