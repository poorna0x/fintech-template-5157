import React from 'react';

/** In-app full-area wait: bounce dots only (no brand logo/name). */
export function AdminScreenLoader({ message }: { message?: string }) {
  return (
    <div className="min-h-screen bg-[#FAFAFA] flex items-center justify-center p-4">
      <div className="text-center">
        <div className="flex items-center justify-center space-x-1">
          <div
            className="w-3 h-3 bg-primary rounded-full animate-bounce"
            style={{ animationDelay: '0ms' }}
          />
          <div
            className="w-3 h-3 bg-primary rounded-full animate-bounce"
            style={{ animationDelay: '150ms' }}
          />
          <div
            className="w-3 h-3 bg-primary rounded-full animate-bounce"
            style={{ animationDelay: '300ms' }}
          />
        </div>
        {message ? <p className="text-muted-foreground text-sm mt-4">{message}</p> : null}
      </div>
    </div>
  );
}

/** Quiet stand-in for the job list so the home layout does not jump in. */
export function AdminListSkeleton() {
  return (
    <div className="space-y-4" aria-hidden>
      {[0, 1, 2].map((row) => (
        <div key={row} className="rounded-lg border border-gray-200 bg-white p-4">
          <div className="flex items-center gap-3">
            <div className="h-6 w-6 shrink-0 rounded-sm bg-gray-200 animate-pulse" />
            <div className="h-4 max-w-[46%] flex-1 rounded bg-gray-200 animate-pulse" />
            <div className="h-6 w-14 rounded bg-gray-100 animate-pulse" />
          </div>
          <div className="mt-4 h-3 w-2/3 rounded bg-gray-100 animate-pulse" />
          <div className="mt-2 h-3 w-1/2 rounded bg-gray-100 animate-pulse" />
        </div>
      ))}
    </div>
  );
}

export function AdminInlineLoader({ message }: { message: string }) {
  return (
    <div className="flex flex-col items-center justify-center py-16 text-center">
      <div className="flex items-center justify-center space-x-1 mb-3">
        <div className="w-2.5 h-2.5 bg-black rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
        <div className="w-2.5 h-2.5 bg-black rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
        <div className="w-2.5 h-2.5 bg-black rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
      </div>
      <p className="text-sm text-gray-600">{message}</p>
    </div>
  );
}
