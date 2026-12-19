import React, { useEffect, useState } from 'react';
import { profileInitials } from './HubProfileAvatar';
import './HubPetAvatar.css';

type Props = {
  name: string;
  avatarUrl?: string | null;
  className?: string;
};

export const HubPetAvatar: React.FC<Props> = ({ name, avatarUrl, className }) => {
  const src = avatarUrl?.trim() || '';
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const showPhoto = Boolean(src) && !failed;

  return (
    <span
      className={['hub-pet-avatar', showPhoto ? 'hub-pet-avatar--photo' : '', className]
        .filter(Boolean)
        .join(' ')}
      aria-hidden
    >
      {showPhoto ? (
        <img
          src={src}
          alt=""
          className="hub-pet-avatar__img"
          onError={() => setFailed(true)}
        />
      ) : (
        profileInitials(name)
      )}
    </span>
  );
};
