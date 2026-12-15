import { useCallback, useEffect, useState } from 'react';
import { PLATFORM_LABELS, type Platform } from '../../shared/types';
import { FEEDBACK_CATEGORIES, type FeedbackView, type FeedbackInput, type UpdateRelease } from '../../shared/services';
import { formatBytes } from '../format';
const categories: Record<string, string> = { Problem: '问题', Suggestion: '建议', Experience: '体验', Other: '其他' };
const statuses: Record<string, string> = { PendingReview: '待审核', Accepted: '已接受', Rejected: '已拒绝', Completed: '已完成', UserClosed: '已关闭' };
interface Ticket {
    id?: string;
    token: string;
    input: FeedbackInput;
    pending: boolean;
    files: Array<{
        name: string;
        size: number;
    }>;
}
const randomToken = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function request<T>(path: string, token?: string, init: RequestInit = {}): Promise<T> { const r = await fetch(path, { ...init, headers: { ...(token ? { 'X-Feedback-Token': token } : {}), ...(typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...init.headers } }); const data = await r.json(); if (!r.ok)
    throw new Error(data.error?.message ?? '请求失败'); return data as T; }
export function ProjectServices({ slug, mode }: {
    slug: string;
    mode: 'updates' | 'feedback';
}) {
    const [releases, setReleases] = useState<UpdateRelease[]>([]);
    const [accepts, setAccepts] = useState(true);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    useEffect(() => { let alive = true; setLoading(true); void request<{
        acceptsFeedback: boolean;
        releases: UpdateRelease[];
    }>(`/api/projects/${slug}/services`).then(data => { if (alive) {
        setReleases(data.releases);
        setAccepts(data.acceptsFeedback);
        setError('');
    } }).catch(e => { if (alive)
        setError(String(e)); }).finally(() => { if (alive)
        setLoading(false); }); return () => { alive = false; }; }, [slug]);
    if (loading)
        return <p className="note-muted" role="status">正在读取项目服务…</p>;
    if (error)
        return <p className="service-error" role="alert">{error}</p>;
    return mode === 'updates' ? <div className="public-services"><div className="service-section-head"><div><h3 className="section-title">版本动态</h3><p className="note-muted">完整安装包始终保留；增量更新由接入的应用客户端选择。</p></div></div>{!releases.length && <p className="service-empty">暂未发布自动更新版本。可在「项目介绍」中查看已有下载。</p>}{releases.map(r => <article className="public-release" key={r.id}><header><strong>v{r.version}</strong><span className="platform-pill">{PLATFORM_LABELS[r.platform as Platform] ?? r.platform}</span><span className="tag">{r.channel}</span><time>{new Date(r.publishedAt).toLocaleDateString()}</time></header>{r.notes && <p className="service-note">{r.notes}</p>}<div className="service-release-footer"><span className="note-muted">整包 {formatBytes(r.full.size)}{r.deltas[0] ? ` · 从 ${r.deltas[0].fromVersion} 更新仅需 ${formatBytes(r.deltas[0].size)}` : ' · 提供完整包'}</span><a className="btn btn-ghost" href={r.full.url} download>下载完整包</a></div></article>)}</div> : <FeedbackForm key={slug} slug={slug} accepts={accepts}/>;
}
function FeedbackForm({ slug, accepts }: {
    slug: string;
    accepts: boolean;
}) {
    const key = `fennec-feedback:${slug}`;
    const [tickets, setTickets] = useState<Ticket[]>(() => { try {
        return JSON.parse(localStorage.getItem(key) ?? '[]');
    }
    catch {
        return [];
    } });
    const [category, setCategory] = useState('Problem');
    const [title, setTitle] = useState('');
    const [body, setBody] = useState('');
    const [name, setName] = useState('');
    const [version, setVersion] = useState('');
    const [files, setFiles] = useState<File[]>([]);
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState('');
    const [error, setError] = useState('');
    const [receipt, setReceipt] = useState<FeedbackView | null>(null);
    const [active, setActive] = useState<Ticket | null>(null);
    const save = useCallback((next: Ticket[]) => { localStorage.setItem(key, JSON.stringify(next)); setTickets(next); }, [key]);
    const refresh = async (ticket: Ticket) => { if (!ticket.id)
        return; setError(''); setBusy(true); try {
        setReceipt(await request<FeedbackView>(`/api/feedback/${ticket.id}`, ticket.token));
        setActive(ticket);
    }
    catch (e) {
        setError(String(e));
    }
    finally {
        setBusy(false);
    } };
    const restore = (ticket: Ticket) => { setCategory(ticket.input.category); setTitle(ticket.input.title); setBody(ticket.input.body); setName(ticket.input.reporterName ?? ''); setVersion(ticket.input.appVersion ?? ''); setFiles([]); setNotice(ticket.files.length ? '已恢复提交内容，请重新选择原附件后重试。' : '已恢复提交内容，可以原样重试。'); };
    return <div className="public-feedback"><div><h3 className="section-title">反馈与建议</h3><p className="note-muted">告诉我们遇到的问题。反馈仅提交者与管理者可见，无需登录。</p></div>{error && <p className="service-error" role="alert">{error}</p>}{notice && <p className="service-success" role="status">{notice}</p>}
 {!accepts && !tickets.some(t => t.pending) ? <p className="service-empty">该项目暂时停止接收新反馈，已有回执仍可查询。</p> : <form className="public-feedback-form" onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setError('');
                setNotice('');
                try {
                    const pending = tickets.find(t => t.pending);
                    const input: FeedbackInput = { submissionId: pending?.input.submissionId ?? crypto.randomUUID(), slug, category: category as FeedbackInput['category'], title, body, reporterName: name, appVersion: version, osDescription: pending?.input.osDescription ?? navigator.platform };
                    if (pending && JSON.stringify(pending.input) !== JSON.stringify(input))
                        throw new Error('还有未确认的反馈，请先点击「恢复提交」原样重试。');
                    if (pending && JSON.stringify(pending.files) !== JSON.stringify(files.map(f => ({ name: f.name, size: f.size }))))
                        throw new Error('请重新选择原来同名、同大小的附件后重试。');
                    const ticket: Ticket = pending ?? { token: randomToken(), input, pending: true, files: files.map(f => ({ name: f.name, size: f.size })) };
                    let next = tickets.filter(t => t.input.submissionId !== ticket.input.submissionId);
                    next = [ticket, ...next];
                    save(next);
                    const result = await request<FeedbackView>('/api/feedback', ticket.token, { method: 'POST', body: JSON.stringify(input) });
                    ticket.id = result.id;
                    save([...next]);
                    for (const f of files)
                        await request(`/api/feedback/${result.id}/attachments`, ticket.token, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(f.name) }, body: f });
                    ticket.pending = false;
                    save([...next]);
                    setReceipt(await request<FeedbackView>(`/api/feedback/${result.id}`, ticket.token));
                    setActive(ticket);
                    setTitle('');
                    setBody('');
                    setFiles([]);
                    setNotice('反馈已提交，回执已保存在此浏览器。建议导出回执以便换设备查询。');
                }
                catch (err) {
                    setError(err instanceof Error ? err.message : String(err));
                }
                finally {
                    setBusy(false);
                }
            }}><fieldset disabled={busy}><div className="service-form-row"><label>分类<select value={category} onChange={e => setCategory(e.target.value)}>{FEEDBACK_CATEGORIES.map(c => <option key={c} value={c}>{categories[c]}</option>)}</select></label><label>应用版本（可选）<input maxLength={40} value={version} onChange={e => setVersion(e.target.value)} placeholder="例如 1.2.0"/></label></div><label>标题<input required maxLength={120} value={title} onChange={e => setTitle(e.target.value)} placeholder="简要说明问题或建议"/></label><label>详细内容<textarea required rows={5} maxLength={10000} value={body} onChange={e => setBody(e.target.value)} placeholder="操作步骤、预期结果与实际结果…"/></label><div className="service-form-row"><label>称呼（可选）<input maxLength={80} value={name} onChange={e => setName(e.target.value)}/></label><label>附件（可选）<input type="file" multiple onChange={e => setFiles(Array.from(e.target.files ?? []))}/></label></div><p className="note-muted">支持图片、日志等附件，最多10个，单个25 MiB、总计50 MiB。请勿提交密码或发布令牌。</p>{files.length > 0 && <p className="note-muted">已选：{files.map(f => f.name).join('、')}</p>}<button className="btn btn-primary" disabled={busy || files.length > 10 || files.some(f => f.size > 25 * 1024 * 1024) || files.reduce((n, f) => n + f.size, 0) > 50 * 1024 * 1024}>{busy ? '正在提交…' : '提交反馈'}</button></fieldset></form>}
 <section className="receipt-section"><div className="service-section-head"><h3 className="section-title">我的回执</h3><label className="receipt-import">导入回执<input type="file" accept=".json" onChange={async (e) => { try {
        const f = e.target.files?.[0];
        if (!f)
            return;
        const t = JSON.parse(await f.text()) as Ticket;
        if (!t.input || t.input.slug !== slug || typeof t.token !== 'string' || !t.id)
            throw new Error('回执不属于本项目或格式不正确');
        save([t, ...tickets.filter(x => x.id !== t.id)]);
        await refresh(t);
    }
    catch (err) {
        setError(String(err));
    }
    finally {
        e.target.value = '';
    } }}/></label></div>{!tickets.length && <p className="note-muted">此浏览器还没有保存的反馈回执。</p>}<div className="receipt-list">{tickets.map(t => <div className="receipt-row" key={t.input.submissionId}><button className="receipt-select" disabled={busy || !t.id} onClick={() => void refresh(t)}><strong>{t.input.title}</strong><span>{t.pending ? '提交未确认' : '查看处理进度'}</span></button>{t.pending && <button className="btn btn-ghost" disabled={busy} onClick={() => restore(t)}>恢复提交</button>}</div>)}</div>
 {receipt && active && <article className="public-receipt"><div className="service-section-head"><strong>{receipt.title}</strong><span className="platform-pill">{statuses[receipt.status]}</span></div><p className="note-muted">回执编号：{receipt.id}</p>{receipt.reply && <p className="service-note">管理者回复：{receipt.reply}</p>}{receipt.rejectionReason && <p className="service-note">拒绝原因：{receipt.rejectionReason}</p>}<div className="actions"><button className="btn btn-ghost" disabled={busy} onClick={() => void refresh(active)}>刷新进度</button><button className="btn btn-ghost" onClick={() => { const url = URL.createObjectURL(new Blob([JSON.stringify(active, null, 2)], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = `feedback-${receipt.id}.json`; a.click(); URL.revokeObjectURL(url); }}>导出私有回执</button><button className="btn btn-ghost" disabled={busy || ['Completed', 'UserClosed'].includes(receipt.status)} onClick={async () => { setBusy(true); try {
        setReceipt(await request<FeedbackView>(`/api/feedback/${receipt.id}/close`, active.token, { method: 'POST' }));
    }
    catch (e) {
        setError(String(e));
    }
    finally {
        setBusy(false);
    } }}>关闭反馈</button></div><p className="note-muted">导出的回执包含查询凭据，请自行保存，不要公开分享。</p></article>}
 </section></div>;
}
