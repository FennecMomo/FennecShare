import { useCallback, useEffect, useState } from 'react';
import { PLATFORM_LABELS, type Platform } from '../../shared/types';
import type { UpdateRelease, ServiceConfig } from '../../shared/services';
import { uploadFile } from './chunkUpload';
import { formatBytes } from '../format';
export async function serviceApi<T>(path: string, init: RequestInit = {}): Promise<T> { const r = await fetch(`/api/admin/services${path}`, { ...init, headers: { 'x-fennec-admin': '1', ...(typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...init.headers }, credentials: 'same-origin' }); const data = await r.json(); if (!r.ok)
    throw new Error(data.error?.message ?? '请求失败'); return data as T; }
export interface ServiceProject {
    slug: string;
    title: string;
    downloads: Array<{
        id?: string;
        fileName: string;
        platform: string;
        version: string | null;
    }>;
}
interface AdminRelease extends UpdateRelease {
    state: string;
    hidden: boolean;
    error?: string;
}
export function UpdatesPanel({ projects }: {
    projects: ServiceProject[];
}) {
    const [slug, setSlug] = useState(projects[0]?.slug ?? '');
    const [releases, setReleases] = useState<AdminRelease[]>([]);
    const [config, setConfig] = useState<ServiceConfig>({ acceptsFeedback: true, maxPatchRatio: 0.6 });
    const [platform, setPlatform] = useState<Platform>('windows');
    const [channel, setChannel] = useState('stable');
    const [version, setVersion] = useState('');
    const [notes, setNotes] = useState('');
    const [file, setFile] = useState<File | null>(null);
    const [existing, setExisting] = useState('');
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState('');
    const [error, setError] = useState('');
    const load = useCallback(async () => { if (!slug)
        return; const r = await serviceApi<{
        releases: AdminRelease[];
        config: ServiceConfig;
    }>(`/projects/${slug}/services`); setReleases(r.releases); setConfig(r.config); }, [slug]);
    useEffect(() => { setError(''); setExisting(''); setFile(null); void load().catch(e => setError(String(e))); }, [load]);
    const building = releases.some(r => r.state === 'building');
    useEffect(() => { if (!building)
        return; const timer = setInterval(() => void load().catch(e => setError(String(e))), 2000); return () => clearInterval(timer); }, [building, load]);
    const act = async (fn: () => Promise<void>) => { setBusy(true); setError(''); try {
        await fn();
        await load();
    }
    catch (e) {
        setError(e instanceof Error ? e.message : String(e));
    }
    finally {
        setBusy(false);
    } };
    const project = projects.find(p => p.slug === slug);
    const manifest = `${location.origin}/api/updates/${slug}/${platform}/${channel}/latest.json`;
    const deltaLabel = (r: AdminRelease) => r.state === 'building' ? '正在准备' : r.state === 'failed' || r.state === 'interrupted' ? '未发布' : r.deltas.length ? '增量已就绪' : r.deltaStatus === 'first-release' ? '首个版本 · 整包' : r.deltaStatus === 'full-only-ratio' ? '补丁较大 · 使用整包' : '使用整包';
    return <div className="service-admin-page">
  <div className="token-heading"><div><h2>版本与增量更新</h2><p className="muted">按平台和渠道分发；先准备产物，再切换更新清单。</p></div><button className="btn subtle" disabled={busy} onClick={() => void act(load)}>刷新</button></div>
  {error && <p className="error" role="alert">{error}</p>}{message && <p className="token-feedback" role="status">{message}</p>}
  <div className="admin-layout"><aside className="admin-list">{projects.map(p => <button key={p.slug} className={p.slug === slug ? 'admin-list-item active' : 'admin-list-item'} disabled={busy} onClick={() => setSlug(p.slug)}><span className="list-text"><strong>{p.title}</strong><span className="muted small">{p.slug}</span></span></button>)}</aside>
  {slug ? <main className="admin-editor"><section className="editor-card"><h3>发布新版本</h3><p className="muted small">新版本必须使用新版本号。安装包保持原始文件名与字节，补丁自动生成并重建校验。</p>
   <fieldset disabled={busy} className="service-fieldset"><div className="service-form-row"><label className="field"><span>目标平台</span><select value={platform} onChange={e => setPlatform(e.target.value as Platform)}>{Object.entries(PLATFORM_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label><label className="field"><span>发布渠道</span><input value={channel} maxLength={32} onChange={e => setChannel(e.target.value)} placeholder="stable"/></label><label className="field"><span>新版本号</span><input value={version} maxLength={40} onChange={e => setVersion(e.target.value)} placeholder="例如 1.2.0"/></label></div>
    <label className="field"><span>更新说明</span><textarea rows={3} value={notes} maxLength={20000} onChange={e => setNotes(e.target.value)} placeholder="本次修复和新增内容"/></label>
    <div className="service-upload-choice"><label className="field"><span>上传新的安装包（支持分片续传）</span><input type="file" onChange={e => { setFile(e.target.files?.[0] ?? null); setExisting(''); }}/></label><span className="muted small">或者</span><label className="field"><span>从当前下载文件发布（沿用其版本与平台）</span><select value={existing} onChange={e => { setExisting(e.target.value); setFile(null); }}><option value="">请选择已上传文件</option>{project?.downloads.map((d, i) => <option key={d.id ?? i} value={d.id ?? String(i)}>{d.fileName} · {d.version ?? '无版本'}</option>)}</select></label></div>
    <button className="btn primary" disabled={!channel || (!file && !existing) || (!existing && !version.trim())} onClick={() => void act(async () => { if (file) {
            await uploadFile(file, { slug, kind: 'update', platform, channel, version: version.trim(), notes }, setMessage);
        }
        else {
            await serviceApi(`/projects/${slug}/updates`, { method: 'POST', body: JSON.stringify({ downloadId: existing, channel, notes }) });
        } setMessage('文件已提交，正在准备更新版本；准备完成后自动生效。'); })}>{busy ? '正在提交…' : '发布版本'}</button>
   </fieldset></section>
   <section className="editor-card"><div className="token-list-head"><h3>更新接入</h3><button className="btn subtle" onClick={() => void navigator.clipboard.writeText(manifest).then(() => setMessage('更新清单地址已复制')).catch(() => setError('复制失败，请手动复制地址'))}>复制地址</button></div><code className="service-endpoint">{manifest}</code><p className="muted small">客户端按当前版本与文件哈希匹配补丁；不匹配或补丁失败时下载完整包。网页不会替访客安装应用。</p></section>
   <section className="editor-card"><h3>发布记录</h3>{!releases.length && <p className="muted token-empty">还没有更新版本，发布首包后会生成更新清单。</p>}{releases.map(r => <article key={r.id} className="service-release"><div className="token-item-title"><strong>{r.version} <span className="muted small">{PLATFORM_LABELS[r.platform as Platform] ?? r.platform} / {r.channel}</span></strong><span className={r.state === 'ready' && !r.hidden ? 'pill ok' : 'pill off'}>{r.hidden ? '已隐藏' : deltaLabel(r)}</span></div><p className="muted small">{r.full.fileName} · {formatBytes(r.full.size)} · {new Date(r.publishedAt).toLocaleString()}</p>{r.deltas.map(d => <p className="service-patch" key={d.baseSha256}>从 {d.fromVersion} 更新：{formatBytes(d.size)}，节省 {Math.round((1 - d.size / r.full.size) * 100)}%</p>)}{r.notes && <p className="service-note">{r.notes}</p>}{r.error && <p className="error">{r.error}</p>}<button className="btn subtle" disabled={busy || r.state !== 'ready'} onClick={() => void act(async () => { await serviceApi(`/projects/${slug}/updates/${r.id}`, { method: 'PATCH', body: JSON.stringify({ hidden: !r.hidden }) }); setMessage(r.hidden ? '版本已恢复' : '版本已从更新清单隐藏'); })}>{r.hidden ? '恢复分发' : '隐藏版本'}</button></article>)}</section>
   <section className="editor-card"><h3>项目服务设置</h3><label className="token-range"><input type="checkbox" checked={config.acceptsFeedback} onChange={e => setConfig({ ...config, acceptsFeedback: e.target.checked })}/>接收用户反馈</label><label className="field narrow"><span>补丁最大比例（0–1）</span><input type="number" min="0.01" max="1" step="0.05" value={config.maxPatchRatio} onChange={e => setConfig({ ...config, maxPatchRatio: Number(e.target.value) })}/></label><p className="muted small">默认 0.6；生成补丁超过整包的60%时仅分发整包。设置影响后续发布。</p><button className="btn primary" disabled={busy} onClick={() => void act(async () => { await serviceApi(`/projects/${slug}/services`, { method: 'PATCH', body: JSON.stringify(config) }); setMessage('服务设置已保存'); })}>保存设置</button></section>
  </main> : <p className="muted">请先创建项目。</p>}</div>
 </div>;
}
