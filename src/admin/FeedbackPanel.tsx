import { useCallback, useEffect, useState } from 'react';
import { FEEDBACK_CATEGORIES, FEEDBACK_STATUSES, type FeedbackView } from '../../shared/services';
import { serviceApi, type ServiceProject } from './ServicesPanel';
export const categoryLabels: Record<string, string> = { Problem: '问题', Suggestion: '建议', Experience: '体验', Other: '其他' };
export const statusLabels: Record<string, string> = { PendingReview: '待审核', Accepted: '已接受', Rejected: '已拒绝', Completed: '已完成', UserClosed: '用户已关闭' };
export function FeedbackPanel({ projects }: {
    projects: ServiceProject[];
}) {
    const [slug, setSlug] = useState('');
    const [status, setStatus] = useState('all');
    const [category, setCategory] = useState('');
    const [search, setSearch] = useState('');
    const [query, setQuery] = useState('');
    const [page, setPage] = useState(1);
    const [items, setItems] = useState<FeedbackView[]>([]);
    const [total, setTotal] = useState(0);
    const [active, setActive] = useState<FeedbackView | null>(null);
    const [reply, setReply] = useState('');
    const [reason, setReason] = useState('');
    const [nextStatus, setNextStatus] = useState('Accepted');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const load = useCallback(async () => { const params = new URLSearchParams({ slug, status, category, query, page: String(page) }); const data = await serviceApi<{
        items: FeedbackView[];
        total: number;
    }>(`/feedback?${params}`); setItems(data.items); setTotal(data.total); }, [slug, status, category, query, page]);
    useEffect(() => { void load().catch(e => setError(String(e))); }, [load]);
    const select = async (item: FeedbackView) => { setError(''); try {
        const f = await serviceApi<FeedbackView>(`/feedback/${item.id}`);
        setActive(f);
        setReply(f.reply);
        setReason(f.rejectionReason);
        setNextStatus(['PendingReview', 'UserClosed'].includes(f.status) ? 'Accepted' : f.status);
    }
    catch (e) {
        setError(String(e));
    } };
    return <div className="service-admin-page"><div className="token-heading"><div><h2>用户反馈</h2><p className="muted">按项目跟进问题与建议，回复会显示在提交者的私有回执中。</p></div><span className="pill">{total} 条记录</span></div>
 {error && <p className="error" role="alert">{error}</p>}{notice && <p className="token-feedback" role="status">{notice}</p>}
 <form className="editor-card service-filter" onSubmit={e => { e.preventDefault(); setPage(1); setQuery(search); }}><label className="field"><span>项目</span><select value={slug} onChange={e => { setSlug(e.target.value); setPage(1); }}><option value="">全部项目</option>{projects.map(p => <option key={p.slug} value={p.slug}>{p.title}</option>)}</select></label><label className="field"><span>状态</span><select value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}><option value="all">全部状态</option>{FEEDBACK_STATUSES.map(s => <option key={s} value={s}>{statusLabels[s]}</option>)}</select></label><label className="field"><span>分类</span><select value={category} onChange={e => { setCategory(e.target.value); setPage(1); }}><option value="">全部分类</option>{FEEDBACK_CATEGORIES.map(c => <option key={c} value={c}>{categoryLabels[c]}</option>)}</select></label><label className="field"><span>搜索</span><input value={search} onChange={e => setSearch(e.target.value)} placeholder="标题或内容"/></label><button className="btn primary">搜索</button><button type="button" className="btn subtle" onClick={() => void load().catch(e => setError(String(e)))}>刷新</button></form>
 <div className="token-workspace"><aside className="token-list">{items.map(f => <button key={f.id} className={active?.id === f.id ? 'service-feedback-item selected' : 'service-feedback-item'} onClick={() => void select(f)}><div className="token-item-title"><strong>{f.title}</strong><span className="pill">{statusLabels[f.status]}</span></div><p className="muted small">{projects.find(p => p.slug === f.slug)?.title ?? f.slug} · {categoryLabels[f.category]}</p><p className="muted small">{new Date(f.createdAt).toLocaleString()}</p></button>)}{!items.length && <p className="token-empty muted">暂无符合条件的反馈</p>}<div className="admin-actions"><button className="btn subtle" disabled={page === 1} onClick={() => setPage(page - 1)}>上一页</button><span className="muted small">{page} / {Math.max(1, Math.ceil(total / 20))}</span><button className="btn subtle" disabled={page * 20 >= total} onClick={() => setPage(page + 1)}>下一页</button></div></aside>
 <section className="editor-card">{active ? <><div className="token-item-title"><h3>{active.title}</h3><span className="pill ok">{statusLabels[active.status]}</span></div><p className="muted small">{active.reporterName || '匿名用户'} · {active.appVersion || '未提供版本'} · {active.osDescription || '未提供系统'}</p><p className="service-note">{active.body}</p>{active.attachments.length > 0 && <div className="service-attachments"><h3>附件</h3>{active.attachments.map(a => <a className="btn subtle" key={a.id} href={`/api/admin/services/feedback/${active.id}/attachments/${a.id}`} download>{a.fileName}</a>)}</div>}<hr className="service-divider"/><label className="field"><span>处理状态</span><select disabled={['Completed', 'UserClosed'].includes(active.status)} value={nextStatus} onChange={e => setNextStatus(e.target.value)}>{['Accepted', 'Rejected', 'Completed'].map(s => <option key={s} value={s}>{statusLabels[s]}</option>)}</select></label><label className="field"><span>回复提交者</span><textarea rows={5} maxLength={10000} value={reply} onChange={e => setReply(e.target.value)}/></label>{nextStatus === 'Rejected' && <label className="field"><span>拒绝原因（必填）</span><textarea rows={2} value={reason} maxLength={1000} onChange={e => setReason(e.target.value)}/></label>}<button className="btn primary" disabled={busy || active.status === 'UserClosed'} onClick={async () => { setBusy(true); setError(''); try {
        const f = await serviceApi<FeedbackView>(`/feedback/${active.id}`, { method: 'PATCH', body: JSON.stringify({ status: nextStatus, reply, rejectionReason: reason }) });
        setActive(f);
        setNotice('处理结果已保存');
        await load();
    }
    catch (e) {
        setError(String(e));
    }
    finally {
        setBusy(false);
    } }}>{busy ? '保存中…' : '保存处理结果'}</button></> : <p className="token-empty muted">从左侧选择反馈，查看内容并处理。</p>}</section></div>
 </div>;
}
