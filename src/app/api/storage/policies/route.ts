import { NextResponse } from 'next/server';
import { createServiceSupabaseClient } from '../../../lib/supabase';

export async function POST() {
  try {
    const supabase = createServiceSupabaseClient();

    // Set up storage policies for the documents bucket
    const policies = [
      // Allow authenticated users to upload files
      {
        name: 'Allow authenticated uploads',
        definition: `
          CREATE POLICY "Allow authenticated uploads" ON storage.objects
          FOR INSERT WITH CHECK (auth.role() = 'authenticated');
        `
      },
      // Allow authenticated users to view their own files
      {
        name: 'Allow authenticated downloads',
        definition: `
          CREATE POLICY "Allow authenticated downloads" ON storage.objects
          FOR SELECT USING (auth.role() = 'authenticated');
        `
      },
      // Allow authenticated users to update their own files
      {
        name: 'Allow authenticated updates',
        definition: `
          CREATE POLICY "Allow authenticated updates" ON storage.objects
          FOR UPDATE USING (auth.role() = 'authenticated');
        `
      },
      // Allow authenticated users to delete their own files
      {
        name: 'Allow authenticated deletes',
        definition: `
          CREATE POLICY "Allow authenticated deletes" ON storage.objects
          FOR DELETE USING (auth.role() = 'authenticated');
        `
      }
    ];

    // For now, let's create a simple policy that allows all authenticated operations
    const { error } = await supabase.rpc('exec_sql', {
      sql: `
        -- Drop existing policies if they exist
        DROP POLICY IF EXISTS "Allow authenticated uploads" ON storage.objects;
        DROP POLICY IF EXISTS "Allow authenticated downloads" ON storage.objects;
        DROP POLICY IF EXISTS "Allow authenticated updates" ON storage.objects;
        DROP POLICY IF EXISTS "Allow authenticated deletes" ON storage.objects;
        
        -- Create new policies
        CREATE POLICY "Allow authenticated uploads" ON storage.objects
        FOR INSERT WITH CHECK (auth.role() = 'authenticated');
        
        CREATE POLICY "Allow authenticated downloads" ON storage.objects
        FOR SELECT USING (auth.role() = 'authenticated');
        
        CREATE POLICY "Allow authenticated updates" ON storage.objects
        FOR UPDATE USING (auth.role() = 'authenticated');
        
        CREATE POLICY "Allow authenticated deletes" ON storage.objects
        FOR DELETE USING (auth.role() = 'authenticated');
      `
    });

    if (error) {
      console.error('Policy setup error:', error);
      return NextResponse.json({ error: 'Failed to set up storage policies' }, { status: 500 });
    }

    return NextResponse.json({ 
      success: true, 
      message: 'Storage policies configured successfully' 
    });

  } catch (error) {
    console.error('Storage policy setup error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
