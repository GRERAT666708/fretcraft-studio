/**
 * FretCraft Studio — Slide-Over Local Song Library Drawer UI
 */

import {
  listLibraryProjects,
  updateProjectMeta,
  deleteProjectById,
  getStorageSummary,
  formatBytes,
} from '../storage/project-store.js';
import { getTuning } from '../guitar/tunings.js';

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDate(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}`;
}

export class LibraryDrawer {
  constructor(rootEl, callbacks = {}) {
    this.root = rootEl;
    this.onOpenProject = callbacks.onOpenProject || (() => {});
    this.onSaveCurrent = callbacks.onSaveCurrent || (() => {});
    this.onImportJson = callbacks.onImportJson || (() => {});
    this.onExportJson = callbacks.onExportJson || (() => {});
    this.onShareLink = callbacks.onShareLink || (() => {});
    this.onToggleSaveAudio = callbacks.onToggleSaveAudio || (() => {});
    this.onCountChange = callbacks.onCountChange || (() => {});
    this.onRenameCurrent = callbacks.onRenameCurrent || (() => {});

    this.isOpen = false;
    this.projects = [];
    this.activeProjectId = null;
    this.hasActiveWork = false;
    this.saveAudioEnabled = true;
    this.searchQuery = '';
    this.onlyFavorites = false;
    this.storageSummary = null;
    this.toastTimer = null;

    this._buildShell();
  }

  _buildShell() {
    this.root.innerHTML = `
      <div class="drawer-backdrop hidden" id="libBackdrop"></div>
      <aside class="library-drawer hidden" id="libPanel" aria-label="我的本地曲库" role="dialog" aria-modal="true">
        <div class="lib-head">
          <div>
            <h2 class="lib-title">我的曲库</h2>
            <p class="lib-sub" id="libStorageInfo">IndexedDB 本地持久化 · 数据仅保存在本机浏览器</p>
          </div>
          <button type="button" class="btn btn-ghost btn-icon-only" id="libCloseBtn" aria-label="关闭曲库">
            <svg class="ico ico-sm" viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>

        <div class="lib-actions-row">
          <button type="button" class="btn btn-primary" id="libSaveNowBtn" disabled>
            <svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><polyline points="17 21 17 13 7 13 7 21"/><polyline points="7 3 7 8 15 8"/></svg>
            保存当前谱面
          </button>
          <button type="button" class="btn" id="libImportBtn">
            <svg class="ico ico-sm" viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
            导入工程
          </button>
          <button type="button" class="btn" id="libShareBtn" disabled title="生成轻量级吉他谱分享链接">
            <svg class="ico ico-sm" viewBox="0 0 24 24"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><line x1="8.59" y1="13.51" x2="15.42" y2="17.49"/><line x1="15.41" y1="6.51" x2="8.59" y2="10.49"/></svg>
            分享链接
          </button>
          <input type="file" id="libImportInput" class="hidden" accept=".json,.fretcraft.json,application/json" />
        </div>

        <div class="lib-prefs-bar">
          <label class="lib-pref-toggle" title="开启后将压缩后的 22kHz 单声道原音一并存入本地浏览器，重新打开可直接原音对比与重新扒谱">
            <input type="checkbox" id="libSaveAudioCheck" checked />
            <span>保存时附带压缩原音</span>
          </label>
          <span class="lib-autosave-hint">改谱自动草稿保存</span>
        </div>

        <div class="lib-filter-row">
          <input type="search" id="libSearchInput" class="lib-search" placeholder="搜索曲名或调弦..." />
          <button type="button" class="fb-btn" id="libFavFilterBtn" title="仅显示收藏曲目">仅看收藏</button>
        </div>

        <div class="lib-toast hidden" id="libToast"></div>

        <div class="lib-list" id="libList"></div>
      </aside>
    `;

    this.backdrop = this.root.querySelector('#libBackdrop');
    this.panel = this.root.querySelector('#libPanel');
    this.listEl = this.root.querySelector('#libList');
    this.storageEl = this.root.querySelector('#libStorageInfo');
    this.saveNowBtn = this.root.querySelector('#libSaveNowBtn');
    this.shareBtn = this.root.querySelector('#libShareBtn');
    this.saveAudioCheck = this.root.querySelector('#libSaveAudioCheck');
    this.searchInput = this.root.querySelector('#libSearchInput');
    this.favFilterBtn = this.root.querySelector('#libFavFilterBtn');
    this.toastEl = this.root.querySelector('#libToast');

    this.backdrop.addEventListener('click', () => this.close());
    this.root.querySelector('#libCloseBtn').addEventListener('click', () => this.close());

    this.saveNowBtn.addEventListener('click', () => this.onSaveCurrent());
    this.shareBtn.addEventListener('click', () => this.onShareLink());

    const importInput = this.root.querySelector('#libImportInput');
    this.root.querySelector('#libImportBtn').addEventListener('click', () => importInput.click());
    importInput.addEventListener('change', (e) => {
      const f = e.target.files?.[0];
      if (f) this.onImportJson(f);
      importInput.value = '';
    });

    this.saveAudioCheck.addEventListener('change', (e) => {
      this.saveAudioEnabled = e.target.checked;
      this.onToggleSaveAudio(this.saveAudioEnabled);
    });

    this.searchInput.addEventListener('input', (e) => {
      this.searchQuery = e.target.value.trim().toLowerCase();
      this._renderList();
    });

    this.favFilterBtn.addEventListener('click', () => {
      this.onlyFavorites = !this.onlyFavorites;
      this.favFilterBtn.classList.toggle('is-active', this.onlyFavorites);
      this._renderList();
    });

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isOpen) this.close();
    });
  }

  setContext({ activeProjectId = null, hasActiveWork = false, saveAudioEnabled = true } = {}) {
    this.activeProjectId = activeProjectId;
    this.hasActiveWork = hasActiveWork;
    this.saveAudioEnabled = saveAudioEnabled;
    this.saveNowBtn.disabled = !hasActiveWork;
    this.shareBtn.disabled = !hasActiveWork;
    this.saveAudioCheck.checked = saveAudioEnabled;
    if (this.isOpen) this._renderList();
  }

  showToast(msg, type = 'info') {
    if (!this.toastEl) return;
    this.toastEl.textContent = msg;
    this.toastEl.className = `lib-toast is-${type}`;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastEl.classList.add('hidden');
    }, 3200);
  }

  async open() {
    this.isOpen = true;
    this.backdrop.classList.remove('hidden');
    this.panel.classList.remove('hidden');
    requestAnimationFrame(() => {
      this.backdrop.classList.add('is-open');
      this.panel.classList.add('is-open');
    });
    await this.refresh();
  }

  close() {
    this.isOpen = false;
    this.backdrop.classList.remove('is-open');
    this.panel.classList.remove('is-open');
    setTimeout(() => {
      if (!this.isOpen) {
        this.backdrop.classList.add('hidden');
        this.panel.classList.add('hidden');
      }
    }, 200);
  }

  async refresh() {
    try {
      const [projects, storage] = await Promise.all([listLibraryProjects(), getStorageSummary()]);
      this.projects = projects;
      this.storageSummary = storage;
      this.onCountChange(projects.length);
      this._renderStorage();
      this._renderList();
    } catch (err) {
      console.warn('Library refresh failed:', err);
    }
  }

  _renderStorage() {
    if (!this.storageEl || !this.storageSummary) return;
    const s = this.storageSummary;
    const modelHint = s.modelCount > 0 ? ` · AI模型 ${formatBytes(s.modelBytes)}` : '';
    this.storageEl.textContent = `已存 ${s.projectCount} 首 · 约 ${formatBytes(s.projectBytes)}${modelHint}`;
  }

  _renderList() {
    const filtered = this.projects.filter((p) => {
      if (this.onlyFavorites && !p.favorite) return false;
      if (this.searchQuery) {
        const hay = `${p.title} ${p.tuningId} ${p.difficultyLabel || ''}`.toLowerCase();
        if (!hay.includes(this.searchQuery)) return false;
      }
      return true;
    });

    if (!filtered.length) {
      this.listEl.innerHTML = `
        <div class="lib-empty">
          <div class="lib-empty-title">${this.projects.length ? '没有匹配的曲目' : '曲库还是空的'}</div>
          <div class="lib-empty-sub">${
            this.projects.length
              ? '试试更换搜索词或取消「仅看收藏」筛选'
              : '上传视频/音频或运行示例曲目扒谱后，系统会自动草稿保存到这里，下次打开直接继续练琴或改谱。'
          }</div>
        </div>
      `;
      return;
    }

    const tierClassMap = { beginner: 'beginner', intermediate: 'intermediate', master: 'master' };

    this.listEl.innerHTML = filtered
      .map((p) => {
        const isCurrent = p.id === this.activeProjectId;
        const tuning = getTuning(p.tuningId || 'standard');
        const diffCls = tierClassMap[p.difficultyTier] || 'intermediate';
        return `
        <article class="lib-card ${isCurrent ? 'is-current' : ''}" data-project-id="${escapeHtml(p.id)}">
          <div class="lib-card-top">
            <button type="button" class="lib-star-btn ${p.favorite ? 'is-fav' : ''}" data-action="fav" title="${p.favorite ? '取消收藏' : '收藏'}">
              <svg class="ico ico-sm ${p.favorite ? 'ico-fill' : ''}" viewBox="0 0 24 24"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
            </button>
            <div class="lib-card-title-wrap" data-action="open">
              <div class="lib-card-title">${escapeHtml(p.title)} ${isCurrent ? '<span class="lib-cur-dot">当前</span>' : ''}</div>
              <div class="lib-card-meta">
                <span>${Math.round(p.bpm || 100)} BPM</span>
                <span>·</span>
                <span>${escapeHtml(tuning.shortLabel || tuning.label)}</span>
                ${p.capo > 0 ? `<span>· Capo ${p.capo}</span>` : ''}
                <span>·</span>
                <span>${p.hasAudio ? `含原音 (${formatBytes(p.audioByteLength)})` : '仅谱面'}</span>
              </div>
            </div>
            <span class="tier-pill sm ${diffCls}">${escapeHtml(p.difficultyLabel || '中等')}</span>
          </div>
          <div class="lib-card-bottom">
            <span class="lib-card-date">更新于 ${formatDate(p.updatedAt)}</span>
            <div class="lib-card-btns">
              <button type="button" class="fb-btn" data-action="open">打开</button>
              <button type="button" class="fb-btn" data-action="rename" title="重命名">改名</button>
              <button type="button" class="fb-btn" data-action="export" title="导出轻量 .fretcraft.json">导出</button>
              <button type="button" class="fb-btn danger" data-action="delete" title="删除工程">删</button>
            </div>
          </div>
        </article>`;
      })
      .join('');

    this.listEl.querySelectorAll('.lib-card').forEach((card) => {
      const id = card.dataset.projectId;
      card.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        const action = btn.dataset.action;
        if (action === 'open') {
          this.onOpenProject(id);
          this.close();
        } else if (action === 'fav') {
          const item = this.projects.find((x) => x.id === id);
          if (item) {
            await updateProjectMeta(id, { favorite: !item.favorite, touchTimestamp: false });
            await this.refresh();
          }
        } else if (action === 'rename') {
          const item = this.projects.find((x) => x.id === id);
          if (!item) return;
          const nextName = window.prompt('输入新的曲目名称：', item.title);
          if (nextName && nextName.trim() && nextName.trim() !== item.title) {
            await updateProjectMeta(id, { title: nextName.trim() });
            if (id === this.activeProjectId) {
              this.onRenameCurrent(nextName.trim());
            }
            await this.refresh();
            this.showToast('曲目名称已更新');
          }
        } else if (action === 'export') {
          this.onExportJson(id);
        } else if (action === 'delete') {
          const item = this.projects.find((x) => x.id === id);
          if (!item) return;
          if (!window.confirm(`确定从本地曲库删除「${item.title}」吗？`)) return;
          await deleteProjectById(id);
          await this.refresh();
          this.showToast('已删除工程');
        }
      });
    });
  }
}
