import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AppsView } from '../views/AppsView';
import type { DockerContainer, StatusResponse } from '../types';

const container = (name: string, publicPort: number, ip: string): DockerContainer => ({
  id: name,
  name,
  image: 'demo:1',
  state: 'running',
  ports: [{ privatePort: 80, publicPort, type: 'tcp', ip }],
});

describe('AppsView', () => {
  it('does not claim a connection it never checks, nor suggest links that cannot open', () => {
    render(
      <AppsView
        status={{ gameManagerUrl: 'http://192.168.1.9:3000' } as StatusResponse}
        bookmarks={[]}
        dockerContainers={[container('jellyfin', 8096, '0.0.0.0'), container('internal-db-ui', 8080, '127.0.0.1')]}
        onReloadBookmarks={() => {}}
        toast={() => {}}
        confirm={async () => true}
      />
    );
    expect(screen.getByText('Game Manager')).toBeInTheDocument();
    expect(screen.queryByText('Connected')).not.toBeInTheDocument();
    expect(screen.getByText('jellyfin')).toBeInTheDocument();
    expect(screen.queryByText('internal-db-ui')).not.toBeInTheDocument();
  });
});
