import { useEffect, useState } from 'react';
import { isLiveMode, supabase } from '@/lib/supabase';
import { validateCookingVideoUrl } from '@/lib/chefVideos';

type KitchenShare = {
  recipeName: string; servings: number; expiresAt: string;
  ingredients: { name: string; quantity: number; unit: string; allergen: string }[];
  instructions: Record<string, { steps: string[]; reviewNote: string }>;
  video: { url: string; title: string; attribution: string } | null;
};

export function SharedChefPortal({ token }: { token: string }) {
  const [share, setShare] = useState<KitchenShare | null>(null);
  const [loading, setLoading] = useState(true);
  const [lang, setLang] = useState('en');
  useEffect(() => {
    let active = true;
    setShare(null);
    setLoading(true);
    if (!isLiveMode || !/^[0-9a-f-]{36}$/i.test(token)) { setLoading(false); return; }
    void Promise.resolve(supabase.rpc('get_kitchen_recipe_share', { p_token: token })).then(({ data, error }) => {
      if (active && !error && data && Array.isArray(data.ingredients) && data.instructions) setShare(data as KitchenShare);
    }).catch(() => {}).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [token]);
  const video = share?.video ? validateCookingVideoUrl(share.video.url) : null;
  return <div className="pp-wallpaper-mobile text-ink"><main className="max-w-xl mx-auto px-4 py-6 flex flex-col gap-4">
    <h1 className="text-2xl font-bold text-leaf-700">PoshanPlate Kitchen</h1>
    {loading ? <p>Loading recipe…</p> : !share ? <p className="pp-card p-5">This recipe link is unavailable, expired or invalid. Ask your kitchen manager for a new link.</p> : <>
      <section className="pp-card p-5"><h2 className="text-xl font-bold">{share.recipeName}</h2><p className="pp-fine">{share.servings} servings · expires {new Date(share.expiresAt).toLocaleDateString()}</p></section>
      <section className="pp-card p-5"><h2 className="font-bold mb-3">Batch ingredients</h2><p className="pp-fine mb-3">Review quantities and allergen information with the kitchen manager before preparing.</p>
        {share.ingredients.map((i, index) => <div key={index} className="py-2 border-b border-line"><p className="font-medium">{i.name} — {i.quantity.toLocaleString(undefined, {maximumFractionDigits: 3})} {i.unit}</p><p className="pp-fine">{i.allergen || 'Allergen verification pending'}</p></div>)}
      </section>
      <section className="pp-card p-5"><h2 className="font-bold mb-3">Preparation instructions</h2><div className="flex gap-2 flex-wrap">{[['en','English'],['kn','ಕನ್ನಡ'],['hi','हिन्दी']].map(([k,v]) => <button key={k} className={lang === k ? 'pp-btn' : 'pp-btn-ghost'} onClick={() => setLang(k)}>{v}</button>)}</div>
        <p className="pp-fine my-3">{share.instructions[lang]?.reviewNote || 'Confirm these instructions with your cook.'}</p>
        <ol className="list-decimal pl-5 space-y-2">{(share.instructions[lang]?.steps ?? []).map((step,index) => <li key={index}>{step}</li>)}</ol>
      </section>
      <section className="pp-card p-5"><h2 className="font-bold mb-3">Cooking video</h2>{video?.valid && share.video ? <><p>{share.video.title}</p><p className="pp-fine">{share.video.attribution}</p><a className="pp-btn mt-3" href={video.canonicalUrl} target="_blank" rel="noopener noreferrer">Open cooking video</a></> : <p>Cooking video not available.</p>}</section>
    </>}
  </main></div>;
}
