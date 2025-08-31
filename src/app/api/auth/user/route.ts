import { NextResponse } from 'next/server';
import { createServiceSupabaseClient } from '../../../lib/supabase';

export async function GET() {
  try {
    const supabase = createServiceSupabaseClient();
    
    const { data: { user }, error } = await supabase.auth.getUser();
    
    if (error) {
      return NextResponse.json({ error: 'Authentication failed' }, { status: 401 });
    }
    
    if (!user) {
      return NextResponse.json({ error: 'No user found' }, { status: 404 });
    }
    
    return NextResponse.json({ 
      user: {
        id: user.id,
        email: user.email,
        created_at: user.created_at
      }
    });
    
  } catch (error) {
    console.error('Auth check error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
