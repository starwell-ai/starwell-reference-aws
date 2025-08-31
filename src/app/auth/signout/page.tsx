'use client';

import { useEffect } from 'react';
import { createClient } from '../../../lib/supabase';
import { useRouter } from 'next/navigation';

export default function SignOutPage() {
  const supabase = createClient();
  const router = useRouter();

  useEffect(() => {
    const signOut = async () => {
      try {
        // Sign out from Supabase
        const { error } = await supabase.auth.signOut();
        
        if (error) {
          console.error('Sign out error:', error);
        } else {
          console.log('Successfully signed out');
        }
      } catch (error) {
        console.error('Sign out error:', error);
      } finally {
        // Always redirect to login page
        router.push('/login');
      }
    };

    signOut();
  }, [supabase.auth, router]);

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 to-indigo-100 flex items-center justify-center">
      <div className="text-center">
        <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mx-auto"></div>
        <p className="mt-4 text-gray-600">Signing out...</p>
      </div>
    </div>
  );
}
