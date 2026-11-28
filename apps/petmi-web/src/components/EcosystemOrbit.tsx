export function EcosystemOrbit() {
  return (
    <div className="pm-orbit" aria-hidden="true">
      <div className="pm-orbit__rings">
        <span className="pm-orbit__ring pm-orbit__ring--1" />
        <span className="pm-orbit__ring pm-orbit__ring--2" />
        <span className="pm-orbit__ring pm-orbit__ring--3" />
      </div>

      <div className="pm-orbit__spin pm-orbit-spin">
        <div className="pm-orbit__node pm-orbit__node--hub">
          <img src="/brand/petmi-hub.svg" alt="" width={96} height={22} />
        </div>
        <div className="pm-orbit__node pm-orbit__node--match">
          <img src="/brand/petmi-match-mark.png" alt="" width={28} height={28} />
          <span>Match</span>
        </div>
        <div className="pm-orbit__node pm-orbit__node--shift">
          <img src="/brand/petmi-shift-mark.svg" alt="" width={28} height={28} />
          <span>Shift</span>
        </div>
      </div>

      <div className="pm-orbit__core">
        <img src="/brand/petmi-mark.svg" alt="" width={64} height={64} />
        <strong>PetMi</strong>
      </div>
    </div>
  );
}
