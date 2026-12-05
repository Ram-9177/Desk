import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';
import { fetchMe } from './api';
import { session, useSession } from './session';
import { Shell } from './Shell';
import { Accounts } from './screens/accounts/Accounts';
import { Home } from './screens/Home';
import { ChoosePassword, SignIn } from './screens/SignIn';
import { Loading, Said } from './ui/kit';

function Signed() {
  const { token, tenant } = useSession();
  const me = useQuery({ queryKey: ['me', token], queryFn: fetchMe });
  // a campus admin and a provider start on their own campus
  useEffect(() => {
    const u = me.data?.user;
    if (u && !tenant && u.tenant_id) session.pickCampus(u.tenant_id);
  }, [me.data, tenant]);
  if (me.isPending) return <Loading what="your desk" />;
  if (me.isError || !me.data) return <Said error={me.error} />;
  if (me.data.user.must_change_pw) return <ChoosePassword />;
  return (
    <Shell me={me.data}>
      <Routes>
        <Route path="/" element={<Home me={me.data} />} />
        <Route path="/accounts/*" element={<Accounts />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </Shell>
  );
}

export function App({ client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 15000 } } }) }: { client?: QueryClient }) {
  const { token } = useSession();
  return (
    <QueryClientProvider client={client}>
      <BrowserRouter basename={import.meta.env.BASE_URL}>{token ? <Signed /> : <SignIn />}</BrowserRouter>
    </QueryClientProvider>
  );
}
