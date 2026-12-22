<script lang="ts">
  import { convertSaveTo3D, loadCount, saveData } from '../stores/save';
  import { showToast } from '../stores/ui';
  import { CITIES } from '@metro-savefile-doctor/core';
  import type { ConversionReport, MetroSaveData } from '@metro-savefile-doctor/core';
  import NeonButton from './NeonButton.svelte';

  type Point = [number, number];

  let busy = false;
  let progress = '';
  let error = '';
  let city = '';
  let cities: typeof CITIES = [];
  let summary: string[] = [];
  let toCheck: string[] = [];
  let fullReport = '';

  $: is3D = $saveData?.data.worldMode === '3d';
  $: hasTrack = Boolean($saveData?.data.tracks?.length);

  function handleLoad(_load: number) {
    clearReport();
    cities = $saveData ? nearbyCities($saveData) : [];
    city = cities[0]?.code ?? '';
  }
  $: handleLoad($loadCount);

  function clearReport() {
    summary = [];
    toCheck = [];
    error = '';
  }

  /** 3D World only works on the built-in cities: offer the save's own first, then the nearest */
  function nearbyCities(save: MetroSaveData): typeof CITIES {
    const starts = (save.data.tracks ?? []).map((track) => track.coords?.[0]).filter(Boolean) as Point[];
    if (!starts.length) return [];
    const mean = (axis: 0 | 1) => starts.reduce((sum, p) => sum + p[axis], 0) / starts.length;
    const lng = mean(0);
    const lat = mean(1);
    const kilometres = (c: (typeof CITIES)[number]) =>
      Math.hypot((c.lng - lng) * Math.cos((lat * Math.PI) / 180), c.lat - lat) * 111;
    const own = (c: (typeof CITIES)[number]) => c.code === save.cityCode;
    return CITIES.filter((c) => own(c) || kilometres(c) < 300).sort(
      (a, b) => Number(own(b)) - Number(own(a)) || kilometres(a) - kilometres(b)
    );
  }

  function describe(result: ConversionReport & { trainsRemoved: number }) {
    const place = (p: Point) => `${p[1].toFixed(5)}, ${p[0].toFixed(5)}`;
    const share = (bad: { m: number }[], km: number) =>
      Math.max(0, 100 * (1 - bad.reduce((sum, x) => sum + x.m, 0) / 1000 / km)).toFixed(1);
    const worstFirst = <T extends { m: number }>(list: T[]) => [...list].sort((a, b) => b.m - a.m);

    const { tunnel, viaduct } = result.km;
    summary = [`Converted ${result.tracks.toLocaleString()} track pieces`];
    if (tunnel) {
      summary.push(
        `Tunnels: ${share(result.tunnelOut, tunnel)}% of ${tunnel.toFixed(0)} km still underground`
      );
    }
    if (viaduct) {
      summary.push(
        `Viaducts: ${share(result.viaductDown, viaduct)}% of ${viaduct.toFixed(0)} km still above the street`
      );
    }
    if (result.trainsRemoved) summary.push(`Removed ${result.trainsRemoved} running trains`);
    if (result.missingGround) summary.push('Some track has no terrain data; sea level was used there');

    toCheck = [
      ...worstFirst(result.tunnelOut).map(
        (x) => `Tunnel comes up for ${x.m.toFixed(0)} m: ${place(x.at)}`
      ),
      ...worstFirst(result.viaductDown).map(
        (x) => `Viaduct comes down for ${x.m.toFixed(0)} m: ${place(x.at)}`
      ),
      ...[...result.steep]
        .sort((a, b) => b.grade - a.grade)
        .map((x) => `Steep, ${x.grade.toFixed(1)}% (limit ${x.limit.toFixed(1)}%): ${place(x.at)}`),
      ...result.closeCrossings.map(
        (x) =>
          `Crossing tracks changed clearance (${Math.abs(x.was).toFixed(1)} m to ${Math.abs(x.now).toFixed(1)} m): ${place(x.at)}`
      ),
    ];
    fullReport = [
      ...summary,
      '',
      'CHECK THESE',
      ...(toCheck.length ? toCheck : ['Nothing to check']),
      '',
      'DEEP TUNNELS AND HIGH VIADUCTS THROUGH HILLS (normal in mountains)',
      ...worstFirst(result.moved).map(
        (x) => `Runs ${x.m.toFixed(0)} m from its 2D height to get through hills: ${place(x.at)}`
      ),
    ].join('\n');
  }

  async function convert() {
    if (!city) {
      showToast("3D World needs one of the game's built-in cities", 'error', 5000);
      return;
    }
    clearReport();
    busy = true;
    progress = 'Preparing...';
    await new Promise((resolve) => setTimeout(resolve, 30)); // let the button redraw
    try {
      const result = await convertSaveTo3D(city, (message) => (progress = message));
      if (!result) return;
      describe(result);
      showToast('Converted to 3D World (not saved yet)', 'success', 5000);
    } catch (err) {
      console.error('Failed to convert:', err);
      error = `Not converted: ${err instanceof Error ? err.message : err}`;
      showToast(error, 'error', 8000);
    } finally {
      busy = false;
    }
  }

  async function copyReport() {
    await navigator.clipboard.writeText(fullReport);
    showToast('Report copied', 'success');
  }
</script>

<div class="world-panel">
  <h3 class="panel-title">3D WORLD (BETA)</h3>

  <label class="check">
    City map
    <select bind:value={city} disabled={busy || is3D || !hasTrack}>
      {#each cities as c}
        <option value={c.code}>{c.name} ({c.code})</option>
      {:else}
        <option value="">No built-in city here</option>
      {/each}
    </select>
  </label>
  <NeonButton color="magenta" small disabled={busy || is3D || !hasTrack} on:click={convert}>
    CONVERT TO 3D WORLD
  </NeonButton>

  <span class="hint">
    {#if busy}
      {progress}
    {:else if is3D}
      This is a 3D World save.
    {:else if !hasTrack}
      There is no track to convert.
    {:else}
      Turns this 2D save into a 3D World save, with real hills and valleys. Downloads terrain, so it
      needs the internet. Your 2D file is not changed: you choose a new file when you save. Terrain:
      mapterhorn.com/attribution
    {/if}
  </span>

  {#if summary.length || error}
    <div class="report">
      {#if error}
        <div class="bad">{error}</div>
        <div class="ok">Nothing was changed.</div>
      {:else}
        {#each summary as line}
          <div class="ok">{line}</div>
        {/each}
        {#if toCheck.length}
          <div>Check these ({toCheck.length}):</div>
          {#each toCheck.slice(0, 6) as line}
            <div>{line}</div>
          {/each}
          {#if toCheck.length > 6}
            <div>The rest are in COPY FULL REPORT.</div>
          {/if}
        {/if}
        <div class="ok">Press SAVE AS to write the new 3D save.</div>
        <div>
          <NeonButton color="cyan" small on:click={copyReport}>COPY FULL REPORT</NeonButton>
        </div>
      {/if}
    </div>
  {/if}
</div>

<style>
  .world-panel {
    background: var(--bg-panel);
    border: 1px solid var(--neon-magenta);
    padding: 16px;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 8px;
  }

  .panel-title {
    font-family: var(--font-pixel);
    font-size: 0.65rem;
    color: var(--neon-magenta);
    text-shadow: 0 0 5px var(--neon-magenta);
    margin-bottom: 8px;
  }

  .check {
    font-family: var(--font-terminal);
    font-size: 0.9rem;
    display: flex;
    align-items: center;
    gap: 6px;
  }

  select {
    background: var(--bg-input);
    color: var(--text-primary);
    border: 1px solid var(--neon-magenta);
    font: inherit;
    padding: 2px 4px;
    max-width: 200px;
  }

  .hint {
    font-family: var(--font-terminal);
    font-size: 0.8rem;
    color: var(--text-muted);
  }

  .report {
    align-self: stretch;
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
</style>
