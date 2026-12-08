'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { fetchCmsPage, type CmsPage } from '../lib/cms';
import { InfoPage } from './info-page';
import { Markdown } from './markdown';

export function CmsPageView({
  slug,
  fallbackTitle,
  fallbackBody,
  kicker,
  children,
}: {
  slug: string;
  fallbackTitle: string;
  fallbackBody: string;
  kicker?: string;
  children?: ReactNode;
}) {
  const [page, setPage] = useState<CmsPage | null>(null);

  useEffect(() => {
    let alive = true;
    fetchCmsPage(slug)
      .then((p) => {
        if (!alive) return;
        setPage(p);
      })
      .catch(() => {
        if (!alive) return;
        setPage(null);
      });
    return () => {
      alive = false;
    };
  }, [slug]);

  const title = page?.title ?? fallbackTitle;
  const body = page?.bodyMd ?? fallbackBody;

  return (
    <InfoPage title={title} kicker={kicker} updatedAt={page?.updatedAt}>
      <Markdown source={body} />
      {children}
    </InfoPage>
  );
}
