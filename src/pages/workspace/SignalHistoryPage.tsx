import React from 'react';
import { Clock3, History } from 'lucide-react';

export const SignalHistoryPage: React.FC = () => (
  <div className="space-y-6">
    <div className="bg-[#152B30] border border-[#1A363E] rounded-2xl p-5 purple-glow-box">
      <div className="space-y-1">
        <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-[#168BFF] flex items-center gap-1">
          <History className="w-3.5 h-3.5" />
          Genuine saved records only
        </span>
        <h2 className="text-lg sm:text-xl font-extrabold text-[#E8F2EE] purple-glow-text">
          Signal History &amp; Outcome Log
        </h2>
        <p className="text-xs text-[#A9BEB5]">
          This page shows saved analysis records only. Sample signals are not displayed.
        </p>
      </div>
    </div>

    <section
      aria-live="polite"
      className="bg-[#152B30] border border-[#1A363E] rounded-2xl p-8 text-center"
      data-testid="signal-history-empty-state"
      role="status"
    >
      <Clock3 className="w-6 h-6 text-[#A9BEB5] mx-auto mb-3" />
      <h3 className="text-sm font-bold text-[#E8F2EE]">No saved signals yet</h3>
      <p className="text-xs text-[#A9BEB5] mt-2">
        Genuine signal records will appear here when they are available. No sample records are used.
      </p>
    </section>
  </div>
);
