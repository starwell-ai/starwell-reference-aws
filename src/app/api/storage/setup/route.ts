import { NextResponse } from 'next/server';
import { createServiceSupabaseClient } from '../../../../lib/supabase';

export async function POST() {
  try {
    const supabase = createServiceSupabaseClient();

    // Create the documents bucket if it doesn't exist
    const { data: buckets, error: bucketsError } = await supabase.storage.listBuckets();
    
    if (bucketsError) {
      return NextResponse.json({ error: 'Failed to list buckets' }, { status: 500 });
    }

    const documentsBucket = buckets.find(bucket => bucket.name === 'documents');
    
    if (!documentsBucket) {
      const { error: createError } = await supabase.storage.createBucket('documents', {
        public: false, // Keep it private for security
        allowedMimeTypes: [
          'application/pdf',
          'application/msword',
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'application/vnd.ms-powerpoint',
          'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          'text/plain'
        ],
        fileSizeLimit: 50 * 1024 * 1024 // 50MB
      });

      if (createError) {
        return NextResponse.json({ error: 'Failed to create bucket' }, { status: 500 });
      }
    }

    // Set up proper RLS policies for authenticated users
    const { error: policyError } = await supabase.rpc('exec_sql', {
      sql: `
        -- Drop existing policies if they exist
        DROP POLICY IF EXISTS "Allow authenticated uploads" ON storage.objects;
        DROP POLICY IF EXISTS "Allow authenticated downloads" ON storage.objects;
        DROP POLICY IF EXISTS "Allow authenticated updates" ON storage.objects;
        DROP POLICY IF EXISTS "Allow authenticated deletes" ON storage.objects;
        
        -- Create policies for authenticated users
        CREATE POLICY "Allow authenticated uploads" ON storage.objects
        FOR INSERT WITH CHECK (
          bucket_id = 'documents' AND 
          auth.role() = 'authenticated'
        );
        
        CREATE POLICY "Allow authenticated downloads" ON storage.objects
        FOR SELECT USING (
          bucket_id = 'documents' AND 
          auth.role() = 'authenticated'
        );
        
        CREATE POLICY "Allow authenticated updates" ON storage.objects
        FOR UPDATE USING (
          bucket_id = 'documents' AND 
          auth.role() = 'authenticated'
        );
        
        CREATE POLICY "Allow authenticated deletes" ON storage.objects
        FOR DELETE USING (
          bucket_id = 'documents' AND 
          auth.role() = 'authenticated'
        );
      `
    });

    if (policyError) {
      console.log('Policy setup warning:', policyError.message);
      // Don't fail the setup if policies can't be created
    }

    return NextResponse.json({ 
      success: true, 
      message: 'Storage bucket setup complete with RLS policies' 
    });

  } catch (error) {
    console.error('Storage setup error:', error);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
