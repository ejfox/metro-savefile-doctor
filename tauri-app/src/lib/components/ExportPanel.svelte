<script lang="ts">
  import { applyCSV, exportTo, loadCount, openEditedCSV } from '../stores/save';
  import { showToast } from '../stores/ui';
  import type { CsvImport, ExportFormat } from '@metro-savefile-doctor/core';
  import NeonButton from './NeonButton.svelte';

  const formats: { id: ExportFormat; label: string; hint: string }[] = [
    { id: 'geojson', label: 'GEOJSON', hint: 'Map layers (geojson.io, QGIS)' },
    { id: 'kml', label: 'KML', hint: 'Google Earth' },
    { id: 'kmz', label: 'KMZ', hint: 'Google Earth (zipped)' },
    { id: 'csv-stations', label: 'STATIONS CSV', hint: 'Spreadsheet of stations' },
    { id: 'csv-routes', label: 'ROUTES CSV', hint: 'Spreadsheet of routes' },
    { id: 'csv-tracks', label: 'TRACKS CSV', hint: 'Spreadsheet of tracks' },
    {
      id: 'csv-edit',
      label: 'EDITABLE CSV',
      hint: 'Names, fares, route settings, owned trains: edit, then IMPORT CSV',
    },
    {
      id: 'csv-all',
      label: 'ALL DATA CSV',
      hint: 'Everything in one CSV (very large, read only)',
    },
  ];

  let busy: ExportFormat | null = null;

  async function doExport(format: ExportFormat) {
    busy = format;
    try {
      const ok = await exportTo(format);
      if (ok) showToast(`Exported ${format.toUpperCase()}!`, 'success');
    } catch (err) {
      showToast(`Export failed: ${err}`, 'error');
    } finally {
      busy = null;
    }
  }

  let importing = false;
  let pending: { file: string; result: CsvImport } | null = null;

  function forgetImport(_load: number) {
    pending = null;
  }
  $: forgetImport($loadCount);

  const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  const show = (value: unknown) =>
    value === null || value === undefined || value === '' ? '(blank)' : String(value);

  async function openCSV() {
    importing = true;
    try {
      const opened = await openEditedCSV();
      if (!opened) return;
      pending = opened;
      const { errors, changes } = opened.result;
      if (errors.length) {
        showToast(`CSV has ${plural(errors.length, 'problem')}; nothing changed`, 'error', 5000);
      } else if (!changes.length) {
        showToast('No changes found in that CSV', 'info');
      }
    } catch (err) {
      showToast(`Import failed: ${err}`, 'error', 5000);
    } finally {
      importing = false;
    }
  }

  function apply() {
    if (!pending) return;
    const applied = applyCSV(pending.result);
    pending = null;
    showToast(`Applied ${plural(applied, 'change')} (not saved yet)`, 'success', 4000);
  }
</script>

<div class="export-panel">
  <h3 class="panel-title">EXPORT</h3>
  <div class="grid">
    {#each formats as f}
      <div class="row">
        <NeonButton color="cyan" small on:click={() => doExport(f.id)}>
          {busy === f.id ? '...' : f.label}
        </NeonButton>
        <span class="hint">{f.hint}</span>
      </div>
    {/each}
  </div>

  <h3 class="panel-title import-title">IMPORT</h3>
  <div class="row">
    <NeonButton color="cyan" small disabled={importing} on:click={openCSV}>
      {importing ? '...' : 'IMPORT CSV'}
    </NeonButton>
    <span class="hint">Load an edited EDITABLE CSV back into this save</span>
  </div>

  {#if pending}
    {@const { changes, errors, warnings, rowsRead } = pending.result}
    <div class="report">
      <div class={errors.length ? 'bad' : 'ok'}>
        {pending.file}: {plural(rowsRead, 'row')} read, {plural(changes.length, 'change')}, {plural(
          errors.length,
          'problem'
        )}
      </div>
      {#each errors.slice(0, 50) as error}
        <div class="bad">{error}</div>
      {/each}
      {#if errors.length > 50}
        <div class="bad">...and {errors.length - 50} more</div>
      {/if}
      {#each warnings.slice(0, 20) as warning}
        <div class="warn">{warning}</div>
      {/each}
      {#if warnings.length > 20}
        <div class="warn">...and {warnings.length - 20} more</div>
      {/if}
      {#each changes.slice(0, 300) as change}
        <div>
          <span class="where">{change.table} / {change.label}</span>
          {change.column}: {show(change.from)} → {show(change.to)}
        </div>
      {/each}
      {#if changes.length > 300}
        <div>...and {changes.length - 300} more</div>
      {/if}
      {#if errors.length}
        <div class="bad">Fix the CSV and import it again. Nothing was changed.</div>
      {/if}
      <div class="row">
        {#if changes.length}
          <NeonButton color="green" small disabled={errors.length > 0} on:click={apply}>
            APPLY {changes.length} CHANGE{changes.length === 1 ? '' : 'S'}
          </NeonButton>
        {/if}
        <NeonButton color="red" small on:click={() => (pending = null)}>CANCEL</NeonButton>
      </div>
    </div>
  {/if}
</div>

<style>
  .export-panel {
    background: var(--bg-panel);
    border: 1px solid var(--neon-cyan);
    padding: 16px;
  }

  .panel-title {
    font-family: var(--font-pixel);
    font-size: 0.65rem;
    color: var(--neon-cyan);
    text-shadow: 0 0 5px var(--neon-cyan);
    margin-bottom: 16px;
  }

  .grid {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }

  .row {
    display: flex;
    align-items: center;
    gap: 10px;
  }

  .import-title {
    margin-top: 20px;
  }

  .report {
    margin-top: 12px;
    border-top: 1px dashed var(--text-dim);
    padding-top: 10px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 320px;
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

  .warn {
    color: var(--neon-orange);
  }

  .where {
    color: var(--neon-cyan);
  }

  .hint {
    font-family: var(--font-terminal);
    font-size: 0.8rem;
    color: var(--text-muted);
  }
</style>
